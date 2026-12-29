import { errorMessage } from '../common/errors.js';

type JobState = 'running' | 'succeeded' | 'failed' | 'cancelled';
export type JobAction = (job: Job) => Promise<string>;

/** 別の処理の実行中 */
export class JobBusyError extends Error {}

/** 利用者による中止 */
export class JobCancelledError extends Error {}

export class Job {
  state: JobState = 'running';
  message = '';
  /** 完了件数(処理中の1件の進み具合は小数) */
  done = 0;
  total = 0;
  succeeded = 0;
  failed = 0;
  private isCancelRequested = false;
  readonly feature: string;
  readonly action: string;

  constructor(feature: string, action: string) {
    this.feature = feature;
    this.action = action;
  }

  cancel(): void {
    this.isCancelRequested = true;
  }

  /** 進捗の更新と中止の確認 */
  report(done: number, total: number, message: string): void {
    this.done = done;
    this.total = total;
    this.message = message;
    if (this.isCancelRequested) {
      throw new JobCancelledError();
    }
  }

  toJSON(): object {
    const { feature, action, state, message, done, total } = this;
    return { feature, action, state, message, done, total };
  }
}

/** 同時に1件だけの実行 */
export class JobRunner {
  current: Job | null = null;
  private running: Promise<void> = Promise.resolve();

  start(feature: string, action: string, execute: JobAction): Job {
    if (this.current?.state === 'running') {
      throw new JobBusyError('別の処理を実行中');
    }
    const job = new Job(feature, action);
    this.current = job;
    this.running = this.run(job, execute);
    return job;
  }

  /** 実行中の処理の中止と後始末の完了待ち */
  async stop(): Promise<void> {
    this.current?.cancel();
    await this.running;
  }

  private async run(job: Job, execute: JobAction): Promise<void> {
    try {
      job.message = await execute(job);
      job.state = 'succeeded';
    } catch (error) {
      if (error instanceof JobCancelledError) {
        job.message = '中止';
        job.state = 'cancelled';
      } else {
        console.error(error);
        job.message = errorMessage(error);
        job.state = 'failed';
      }
    }
  }
}
