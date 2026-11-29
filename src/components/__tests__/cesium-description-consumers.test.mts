import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { CallbackProperty, Cartesian3, Cartographic, ConstantProperty, JulianDate, Math as CesiumMath } from 'cesium';
import { AutoFollowEngine } from '../gods-vision/AutoFollowEngine.ts';

const NOW = Date.UTC(2026, 10, 29, 12);
const HTML = '<b>Original &amp; description</b><br/>Line two';

function globeMethods() {
  const source = readFileSync(new URL('../GlobeDataManager.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('GlobeDataManager.ts', source, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'GlobeDataManager');
  assert.ok(declaration && ts.isClassDeclaration(declaration));
  const names = ['getLayerEntitiesWithTimestamps', 'getEventBlocks'];
  const methods = declaration.members.filter(node => ts.isMethodDeclaration(node) && names.includes(node.name.getText(parsed)));
  assert.equal(methods.length, names.length);
  const constants = parsed.statements.filter(node => ts.isVariableStatement(node)
    && node.declarationList.declarations.some(item => ['LAYER_BASE_SEVERITY', 'SWIMLANE_CATEGORY_MAP'].includes(item.name.getText(parsed))));
  assert.equal(constants.length, 2);
  const helper = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'readDescriptionValue');
  assert.ok(helper, 'extract the actual description reader with its consumer methods');
  const compiled = ts.transpileModule(`${helper.getText(parsed)}
    ${constants.map(node => node.getText(parsed)).join('\n')}
    class Subject { ${methods.map(node => node.getText(parsed)).join('\n')} }
    return Subject.prototype;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function('JulianDate', 'Cartographic', 'CesiumMath', compiled)(JulianDate, Cartographic, CesiumMath);
}

const methods = globeMethods();
const cases = [
  { name: 'raw HTML string', value: HTML, kind: 'raw' },
  { name: 'raw empty string', value: '', kind: 'raw' },
  { name: 'missing description', value: undefined, kind: 'raw' },
  { name: 'null description', value: null, kind: 'raw' },
  { name: 'ConstantProperty HTML', value: HTML, kind: 'constant' },
  { name: 'time-dependent Property HTML', value: HTML, kind: 'timed' },
  { name: 'empty property result', value: '', kind: 'constant' },
  { name: 'undefined property result', value: undefined, kind: 'timed' },
  { name: 'null property result', value: null, kind: 'timed' },
  { name: 'zero property result', value: 0, kind: 'timed' },
  { name: 'false property result', value: false, kind: 'timed' },
  { name: 'object property result', value: { original: true }, kind: 'timed' },
] as const;

for (const consumer of ['getLayerEntitiesWithTimestamps', 'getEventBlocks', 'AutoFollowEngine'] as const) {
  for (const fixture of cases) {
    test(`${consumer} preserves ${fixture.name} and existing time/metadata semantics`, t => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW });
      const descriptionTimes: JulianDate[] = [];
      let description: unknown = fixture.value;
      if (fixture.kind === 'constant') description = new ConstantProperty(fixture.value);
      if (fixture.kind === 'timed') description = new CallbackProperty(time => {
        assert.ok(time);
        assert.equal(JulianDate.toDate(time).getTime(), NOW);
        return fixture.value;
      }, false);
      if (fixture.kind !== 'raw') {
        const property = description as ConstantProperty;
        const original = property.getValue.bind(property);
        t.mock.method(property, 'getValue', time => {
          descriptionTimes.push(time);
          return original(time);
        });
      }
      let descriptionReads = 0;
      const positionTimes: JulianDate[] = [];
      const timestampTimes: JulianDate[] = [];
      const playbackMs = NOW + 2 * 3_600_000;
      const entity = {
        id: 'a', name: 'Entity fallback', show: true,
        get description() { descriptionReads++; return description; },
        position: { getValue(time: JulianDate) { positionTimes.push(time); return Cartesian3.fromDegrees(-70.25, 12.5); } },
        properties: { getValue(time: JulianDate) { timestampTimes.push(time); return { timestamp: consumer === 'AutoFollowEngine' ? playbackMs : NOW }; } },
      };
      const source = { show: true, entities: { values: [entity] } };
      let result;
      if (consumer === 'AutoFollowEngine') {
        const flyTo = t.mock.fn();
        const engine = new AutoFollowEngine({ camera: { flyTo } } as never, () => new Map([['earthquakes', source]]) as never);
        engine.refreshAtTime(playbackMs);
        assert.equal(engine.active, false);
        assert.equal(engine.targetCount, 1);
        assert.equal(flyTo.mock.callCount(), 0, 'inactive refresh must not move the camera');
        result = engine.currentTarget!;
        assert.equal(result.name, fixture.value ?? 'Entity fallback', 'retain nullish-only fallback, including nonstring property values');
        assert.equal(result.score, 4.097, 'earthquake weight, deterministic id jitter, and playback boost remain intact');
        assert.equal(result.layer, 'earthquakes');
      } else {
        const subject = { layers: new Map([['earthquakes', { source }]]) };
        const output = methods[consumer].call(subject, 'earthquakes');
        assert.equal(output.length, 1);
        result = output[0];
        const expected = typeof fixture.value === 'string' ? fixture.value : 'Entity fallback';
        assert.equal(consumer === 'getEventBlocks' ? result.name : result.description, expected);
        assert.equal(result.severity, 5);
        if (consumer === 'getEventBlocks') {
          assert.equal(result.layerName, 'earthquakes');
          assert.equal(result.category, 'seismic');
          assert.equal(result.startMs, NOW);
          assert.equal(result.endMs, NOW + 3_600_000);
          assert.equal(result.isForecast, false);
        } else assert.equal(result.timeMs, NOW);
      }
      assert.equal(result.id, 'a');
      assert.ok(Math.abs(result.lat - 12.5) < 1e-10);
      assert.ok(Math.abs(result.lon + 70.25) < 1e-10);
      assert.equal(descriptionReads, 1, 'read the description accessor once');
      assert.equal(descriptionTimes.length, fixture.kind === 'raw' ? 0 : 1, 'evaluate a property once and never evaluate a string');
      assert.equal(positionTimes.length, 1);
      assert.equal(timestampTimes.length, 1);
      assert.equal(JulianDate.toDate(timestampTimes[0]!).getTime(), NOW);
      if (fixture.kind !== 'raw') assert.equal(descriptionTimes[0], timestampTimes[0], 'description must use the timestamp metadata JulianDate');
      if (consumer === 'AutoFollowEngine') {
        assert.notEqual(positionTimes[0], timestampTimes[0], 'preserve the independently sampled position time');
        assert.equal(JulianDate.toDate(positionTimes[0]!).getTime(), NOW);
      } else assert.equal(positionTimes[0], timestampTimes[0]);
    });
  }
}

for (const consumer of ['getLayerEntitiesWithTimestamps', 'getEventBlocks', 'AutoFollowEngine'] as const) {
  test(`${consumer} retains layer fallback when name and description are absent`, () => {
    const source = { show: true, entities: { values: [{ id: 'fallback', show: true,
      position: { getValue: () => Cartesian3.fromDegrees(0, 0) } }] } };
    if (consumer === 'AutoFollowEngine') {
      const engine = new AutoFollowEngine({} as never, () => new Map([['earthquakes', source]]) as never);
      engine.refreshAtTime(NOW);
      assert.equal(engine.currentTarget?.name, 'earthquakes');
    } else {
      const output = methods[consumer].call({ layers: new Map([['earthquakes', { source }]]) }, 'earthquakes');
      assert.equal(output.length, 1);
      assert.equal(consumer === 'getEventBlocks' ? output[0].name : output[0].description, 'earthquakes');
    }
  });
}

test('globe descriptions preserve differing visibility rules and timestamp fallback', t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const entity = { id: 'hidden', name: 'Fallback', show: false, description: new ConstantProperty(HTML),
    position: { getValue: () => Cartesian3.fromDegrees(0, 0) } };
  const subject = { layers: new Map([['earthquakes', { source: { show: true, entities: { values: [entity] } } }]]) };
  assert.equal(methods.getLayerEntitiesWithTimestamps.call(subject, 'earthquakes').length, 0);
  const [block] = methods.getEventBlocks.call(subject);
  assert.equal(block.name, HTML);
  assert.equal(block.startMs, NOW);
  assert.equal(block.isForecast, false);
  assert.equal(methods.getLayerEntitiesWithTimestamps.call(subject, 'missing-layer').length, 0);
});

for (const consumer of ['getLayerEntitiesWithTimestamps', 'getEventBlocks', 'AutoFollowEngine'] as const) {
  test(`${consumer} skips missing positions before reading descriptions`, () => {
    const source = { show: true, entities: { values: [{ id: 'no-position', show: true,
      get description() { assert.fail('an entity without a position must not read its description'); } }] } };
    if (consumer === 'AutoFollowEngine') {
      const engine = new AutoFollowEngine({} as never, () => new Map([['earthquakes', source]]) as never);
      engine.refreshAtTime(NOW);
      assert.equal(engine.targetCount, 0);
      assert.equal(engine.currentTarget, null);
    } else {
      assert.equal(methods[consumer].call({ layers: new Map([['earthquakes', { source }]]) }, 'earthquakes').length, 0);
    }
  });
}
