import { tap } from 'node:test/reporters';

export default async function* strict(source) {
  let incomplete = 0;
  async function* inspect() {
    for await (const event of source) {
      if (event.type === 'test:pass' && (event.data.skip || event.data.todo)) incomplete++;
      yield event;
    }
  }
  yield* tap(inspect());
  if (incomplete) {
    process.exitCode = 1;
    yield 'Incomplete tests: ' + incomplete + '\n';
  }
}
