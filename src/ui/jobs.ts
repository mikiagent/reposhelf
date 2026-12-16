import crypto from 'node:crypto';
import type http from 'node:http';

export interface JobEvent {
  type: string;
  [key: string]: unknown;
}

interface JobRecord {
  id: string;
  events: JobEvent[];
  done: boolean;
  clients: Set<http.ServerResponse>;
}

const jobs = new Map<string, JobRecord>();

export function createJob(): {
  id: string;
  emit: (event: JobEvent) => void;
  finish: (event: JobEvent) => void;
} {
  const id = crypto.randomBytes(8).toString('hex');
  const record: JobRecord = {
    id,
    events: [],
    done: false,
    clients: new Set(),
  };
  jobs.set(id, record);

  const sendToAll = (ev: JobEvent): void => {
    const payload = `data: ${JSON.stringify(ev)}\n\n`;
    for (const res of record.clients) {
      if (!res.writableEnded) {
        res.write(payload);
      }
    }
  };

  return {
    id,
    emit(event: JobEvent) {
      record.events.push(event);
      sendToAll(event);
    },
    finish(event: JobEvent) {
      record.events.push(event);
      record.done = true;
      sendToAll(event);
      for (const res of record.clients) {
        if (!res.writableEnded) {
          res.end();
        }
      }
      record.clients.clear();
      setTimeout(() => {
        jobs.delete(id);
      }, 10 * 60 * 1000).unref();
    },
  };
}

export function subscribeJob(jobId: string, res: http.ServerResponse): boolean {
  const record = jobs.get(jobId);
  if (!record) return false;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store',
    Connection: 'keep-alive',
  });

  for (const ev of record.events) {
    res.write(`data: ${JSON.stringify(ev)}\n\n`);
  }

  if (record.done) {
    res.end();
    return true;
  }

  record.clients.add(res);
  res.on('close', () => {
    record.clients.delete(res);
  });
  return true;
}
