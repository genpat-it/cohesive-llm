import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Store} from '../src/store.ts';

test('the demo account stays in its own database and keeps its projects across restarts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'studio-demo-'));
  t.after(() => rm(directory, {force:true, recursive:true}));

  const hosted = new Store(join(directory, 'hosted.sqlite'));
  try {
    hosted.openAccountMode(false);
    assert.equal(hosted.login('admin', 'admin'), null);
    assert.throws(() => hosted.addUser('admin', 'admin'), /12 characters/);
    hosted.addUser('scientist', 'test-only-password');
    assert.throws(() => hosted.openAccountMode(true), /its own database/);
  } finally {
    hosted.close();
  }

  const demo = new Store(join(directory, 'demo.sqlite'));
  try {
    demo.openAccountMode(true);
    const session = demo.login('admin', 'admin');
    assert.ok(session);
    demo.addProject(session.user.id, 'Persistent project');
  } finally {
    demo.close();
  }

  const reopened = new Store(join(directory, 'demo.sqlite'));
  try {
    assert.throws(() => reopened.openAccountMode(false), /local demo/);
    reopened.openAccountMode(true);
    const session = reopened.login('admin', 'admin');
    assert.ok(session);
    assert.equal(reopened.projects(session.user.id)[0].name, 'Persistent project');
  } finally {
    reopened.close();
  }
});
