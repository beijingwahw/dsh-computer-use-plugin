// Group runtime modules by their actual entry points, with one copy of shared state.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { build, version } from 'esbuild';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = files => sha(files.map(f => f.path + ':' + f.sha256 + '\n').join(''));
const rel = (dir, file) => relative(dir, file).split(sep).join('/');
const list = dir => readdirSync(dir, { recursive:true }).map(p => p.split(sep).join('/')).sort();

// The map is the complete input inventory, not just modules visited by the plugin entry.
export function readInventory() {
  const input = JSON.parse(readFileSync('dist/.manifest.json'));
  const paths = input.files.map(f => f.path).sort();
  assert.equal(input.moduleCount, paths.length);
  assert.deepEqual(paths, list('dist').filter(f => f.endsWith('.js')));
  assert.deepEqual(paths, list('src').filter(f => f.endsWith('.ts') && !/\.(tmp|d)\.ts$/.test(f))
    .map(f => f.slice(0,-3) + '.js').sort());
  assert.equal(digest(input.files), input.contentDigest);
  const sources = new Map();
  for (const {path, bytes, sha256} of input.files) {
    const file = join('dist', path);
    assert.ok(statSync(file).isFile());
    const buffer = readFileSync(file);
    assert.equal(buffer.length, bytes, path);
    assert.equal(sha(buffer), sha256, path);
    sources.set(path, buffer.toString('utf8'));
  }
  return {input, sources};
}

// Public and offline diagnostic roots are separate. Extra components cannot
// become startup side effects. Any unclassified addition fails the inventory check.
const roots = [
  'index.js', 'tools/index.js', 'doctorCli.js',
  'knowledge/index.js', 'orchestration/index.js', 'sandbox/index.js', 'processScore.js',
  'autonomy/policyEngine.js', 'autonomy/wordChoices.js', 'textReader.js', '_legacyDeps.js',
];
const resourcePaths = new Set([
  'autonomy/videoTutorial.js', 'autonomy/wordChoices.js', 'physicalExecution/serviceManager.js',
  'doctorRules.helpers.js', 'qualityDoctor.js', 'organCensus.js',
]);

export function staticClosure(outputs, entry) {
  const visited = new Set([entry]);
  for (const file of visited) {
    assert.ok(outputs[file], 'Unresolved internal entry ' + file);
    for (const edge of outputs[file].imports) {
      if (!edge.external && edge.kind === 'import-statement') visited.add(edge.path);
    }
  }
  return Array.from(visited).sort();
}

export async function compactGraph(outdir) {
  const {input, sources} = readInventory();

  // Type-only modules may retain documentation comments in the tsc output.
  const typeRoots = ['autonomy/runtime.deps.js', 'autonomy/runtime.types.js',
    'knowledge/contracts.js', 'recoveryEfficacy.contracts.js', 'vlm/providers/ensemble.types.js'];
  const result = await build({
    entryPoints: [...roots, ...typeRoots].map(e => join('dist', e)), outdir, outbase:'dist',
    bundle:true, splitting:true, platform:'node', format:'esm', target:'node20',
    packages:'external', treeShaking:false, keepNames:true, charset:'utf8',
    legalComments:'inline', chunkNames:'part-[hash]', metafile:true, write:false,
    plugins:[{name:'verified-inputs', setup(b) {
      b.onLoad({filter:/\.js$/}, args => {
        const name = rel('dist', args.path);
        let contents = sources.get(name);
        assert.notEqual(contents, undefined, name);
        if (contents.includes('import.meta.url')) {
          assert.ok(resourcePaths.has(name), 'Review module-relative resources in ' + name);
          // All shared chunks live at the dist root. Preserve the original URL
          // used for the Python service, local dictionary and diagnostic paths.
          if (name.includes('/')) contents = contents.replaceAll('import.meta.url',
            'new URL(' + JSON.stringify('./'+name) + ', import.meta.url).href');
        }
        return {contents,loader:'js'};
      });
    }}],
  });
  const {inputs, outputs} = result.metafile;
  assert.deepEqual(Object.keys(inputs).map(p => rel('dist', p)).sort(), [...sources.keys()].sort());
  const groups = {};
  const claimed = new Set();
  const files = result.outputFiles.map(({path, contents}) => {
    const name = rel(outdir, path);
    assert.ok(!name.startsWith('../') && name.endsWith('.js'));
    return {path:name,bytes:contents.byteLength,sha256:sha(contents)};
  }).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const [out, meta] of Object.entries(outputs)) {
    const name = rel(outdir, out);
    const members = Object.keys(meta.inputs).map(f => rel('dist', f)).sort();
    for (const f of members) {
      assert.ok(!claimed.has(f), 'Duplicated module state ' + f);
      claimed.add(f);
    }
    if (members.some(f => resourcePaths.has(f))) assert.equal(posix.dirname(name), '.');
    for (const dep of meta.imports) if (!dep.external) assert.ok(outputs[dep.path], dep.path);
    groups[name] = {members, imports:meta.imports.filter(e => !e.external)
      .map(e => ({path:rel(outdir,e.path), kind:e.kind}))};
  }
  const typeOnly = [...sources.keys()].filter(name => !claimed.has(name));
  for (const name of [...typeRoots,...typeOnly]) {
    assert.match(sources.get(name).replace(/^\s*\/\/.*$/gm, '').trim(), /^export\s*\{\s*\};?$/, name);
  }
  const entry = Object.keys(outputs).find(out => rel(outdir,out) === 'index.js');
  const startup = staticClosure(outputs, entry).map(out => rel(outdir,out));
  assert.ok(!startup.includes('doctorCli.js'));
  const manifest = {schema:1, gitHead:input.gitHead, node:input.node, moduleCount:files.length, files,
    summary:{totalBytes:files.reduce((sum,f) => sum+f.bytes,0),count:files.length},contentDigest:digest(files),
    compact:{version,sourceDigest:input.contentDigest,sourceCount:sources.size,roots, typeRoots, typeOnly,
      startup, groups}};
  return {manifest, outputs:result.outputFiles};
}
