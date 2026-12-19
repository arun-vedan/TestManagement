// Child process for the Ctrl+C test: records until SIGINT, then reports.
import { RecordingSession } from '../../src/record/session';

async function main() {
  const session = new RecordingSession({ testCaseId: 'TC-1', application: 'fx', baseUrl: process.argv[2], startUrl: `${process.argv[2]}/dupes`, existing: [], headless: true, log: () => undefined });
  process.once('SIGINT', () => void session.stop());
  await session.start();
  process.stdout.write('READY\n');
  await session.done;
  await session.stop();
  // Something slow after the stop, the way a save is.
  await new Promise((r) => setTimeout(r, 300));
  process.stdout.write(`STOPPED steps=${session.result().spec.steps.length}\n`);
}

main().then(
  () => process.exit(0),
  (err) => {
    process.stderr.write(String(err));
    process.exit(1);
  }
);
