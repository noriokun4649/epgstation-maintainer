import { errorMessage } from './common/errors.js';
import { loadConfig } from './config/config.js';
import { Application } from './web/application.js';
import { createWebServer } from './web/server.js';

async function start(): Promise<void> {
  const config = loadConfig(process.env);
  const application = new Application(config);
  await application.initialize();

  const server = createWebServer(application, config.allowedHosts);
  server.on('error', (error) => {
    console.error(`起動失敗: ${error.message}`);
    process.exit(1);
  });
  server.listen(config.port, config.host, () => console.log(`http://${config.host}:${config.port}/`));

  const stop = async (): Promise<void> => {
    await application.runner.stop();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

start().catch((error: unknown) => {
  console.error(`起動失敗: ${errorMessage(error)}`);
  process.exitCode = 1;
});
