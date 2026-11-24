import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveDocumentToDb, getDocumentListFromDb } from '../src/lib/storage.ts';

function browserFixture(t, onTransaction, value) {
  const request = { result: value };
  let closeCount = 0;
  globalThis.window = {};
  globalThis.indexedDB = {
    open() {
      const open = {
        result: {
          close() { closeCount++; },
          transaction() {
            const tx = { error: null, objectStore() { return { put: () => request, getAll: () => request }; } };
            queueMicrotask(() => onTransaction(tx, request));
            return tx;
          },
        },
      };
      queueMicrotask(() => open.onsuccess());
      return open;
    },
  };
  t.after(() => { delete globalThis.window; delete globalThis.indexedDB; });
  return () => closeCount;
}

test('a successful write returns only after the transaction completes', async t => {
  let fireCommit;
  const transactionOpened = new Promise(resolve => { fireCommit = resolve; });
  const closed = browserFixture(t, tx => fireCommit(() => tx.oncomplete()), 1);
  let saved = false;
  const operation = saveDocumentToDb({ id: 'doc' }).then(() => { saved = true; });
  const commit = await transactionOpened;
  assert.equal(saved, false);
  commit();
  await operation;
  assert.equal(closed(), 1);
});

test('a failed commit rejects the write and closes the database', async t => {
  const closed = browserFixture(t, tx => {
    tx.error = new Error('QuotaExceededError');
    tx.onabort();
  }, 1);
  await assert.rejects(saveDocumentToDb({ id: 'doc' }), /QuotaExceededError/);
  assert.equal(closed(), 1);
});

test('the list returns most recent metadata without PDF bytes', async t => {
  const closed = browserFixture(t, tx => tx.oncomplete(), [
    { id: 'older', updatedAt: 1, pdfBytes: new ArrayBuffer(1) },
    { id: 'newer', updatedAt: 2, pdfBytes: new ArrayBuffer(1) },
  ]);
  assert.deepEqual(await getDocumentListFromDb(), [{ id: 'newer', updatedAt: 2 }, { id: 'older', updatedAt: 1 }]);
  assert.equal(closed(), 1);
});
