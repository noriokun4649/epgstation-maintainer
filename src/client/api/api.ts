export interface Job {
  feature: string;
  action: string;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  message: string;
  done: number;
  total: number;
}

export interface Status {
  version: string;
  job: Job | null;
  /** 設定の問題(問題なしの場合はnull) */
  problem: string | null;
  recordingCount: number;
}

export interface Channel {
  id: number;
  name: string;
}

export interface Settings {
  databasePath: string;
  recorded: { name: string; path: string }[];
  epgstationUrl: string;
  mirakurunUrl: string;
}

interface Connection {
  isConnected: boolean;
  message: string;
}

export interface ConnectionCheck {
  epgstation: Connection;
  mirakurun: Connection;
  recordedNames: string[];
}

/** bodyがある場合はPOST */
export async function request<Result>(path: string, body?: object): Promise<Result> {
  const options: RequestInit = {};
  if (body !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`/api/${path}`, options);
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error);
  }
  return result;
}
