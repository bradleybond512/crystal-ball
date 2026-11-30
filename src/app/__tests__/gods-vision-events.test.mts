import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import ts from 'typescript';

import { bindGodsVisionControls } from '../gods-vision-events.ts';

test('God\'s Vision button toggles once and teardown detaches both listeners', () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const document = window.document;
  document.body.innerHTML = '<button id="godsVisionBtn"><span>Open globe</span></button>';
  let toggles = 0;

  const release = bindGodsVisionControls(document, () => {
    toggles += 1;
  });
  const label = document.querySelector('#godsVisionBtn span');
  assert.ok(label);

  label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(toggles, 1);

  release();
  label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  document.dispatchEvent(new window.CustomEvent('cb:toggle-gods-vision'));
  assert.equal(toggles, 1);
});

test('App owns and releases the God\'s Vision control binding', () => {
  const appSource = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8');

  assert.match(appSource, /this\.releaseGodsVisionControls = bindGodsVisionControls\(/);
  assert.match(appSource, /this\.releaseGodsVisionControls\(\)/);
});

function appToggle() {
  const source = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('App.ts', source, ts.ScriptTarget.Latest, true);
  const app = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'App');
  assert.ok(app && ts.isClassDeclaration(app));
  const method = app.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === 'toggleGodsVision');
  assert.ok(method);
  const compiled = ts.transpileModule(`class Subject { ${method.getText(parsed)} }\nreturn Subject.prototype.toggleGodsVision;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return (View: new (token?: string) => unknown, events: string[]) => new Function(
    'require', 'window', 'deploymentAssetUrl', 'getRuntimeConfigSnapshot', compiled,
  )((id: string) => {
    assert.equal(id, '@/components/GodsVisionView');
    events.push('import');
    return { GodsVisionView: View };
  }, {}, () => { events.push('base-url'); return '/cesium/'; }, () => ({ secrets: {} }));
}

const makeToggle = appToggle();

for (const state of ['absent', 'active', 'exited'] as const) {
  test(`App globe toggle handles an ${state} view with one activation`, async () => {
    const events: string[] = [];
    class View {
      isActive = false;
      constructor() { events.push('create'); }
      enter() { this.isActive = true; events.push('enter'); }
    }
    const existing = state === 'absent' ? null : {
      isActive: state === 'active',
      destroy() { this.isActive = false; events.push('destroy'); },
    };
    const subject = { godsVisionView: existing as typeof existing | View };
    await makeToggle(View, events).call(subject);
    if (state === 'active') {
      assert.equal(subject.godsVisionView, null);
      assert.deepEqual(events, ['destroy'], 'active toggle closes without importing or recreating');
    } else {
      assert.ok(subject.godsVisionView instanceof View, 'one activation must create the replacement view');
      assert.equal(subject.godsVisionView.isActive, true);
      assert.deepEqual(events, [...(state === 'exited' ? ['destroy'] : []), 'base-url', 'import', 'create', 'enter']);
    }
  });
}
