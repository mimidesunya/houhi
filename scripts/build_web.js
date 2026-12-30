const fs = require('fs');
const path = require('path');
const { compileTs, requireTs } = require('./ts_loader');
const { buildAiKits } = require('./build_ai_kits');

const projectRoot = path.resolve(__dirname, '..');
// 出力先。既定は web/。試験では HOUHI_WEB_OUT_DIR で別のフォルダへ作って比べる（tests/build_web.test.js）
const webDir = process.env.HOUHI_WEB_OUT_DIR ? path.resolve(process.env.HOUHI_WEB_OUT_DIR) : path.join(projectRoot, 'web');
const vendorDir = path.join(webDir, 'vendor');

const pdfEntryId = 'src/web/app';
const draftingEntryId = 'src/web/drafting';
const archiveEntryId = 'src/web/archive';
const stampEntryId = 'src/web/stamp';
const faxEntryId = 'src/web/fax';
const virtualTeamInstructionFileName = '仮想チーム構成.md';
const virtualTeamArchiveSectionHeading = '## AIアーカイブで使う場合';
const moduleFiles = {
  'src/base/court_markdown': path.join(projectRoot, 'src/base/court_markdown.ts'),
  'src/base/court_check': path.join(projectRoot, 'src/base/court_check.ts'),
  'src/lib/stamp_core': path.join(projectRoot, 'src/lib/stamp_core.ts'),
  'src/lib/template_catalog': path.join(projectRoot, 'src/lib/template_catalog.ts'),
  'src/lib/paged_toc': path.join(projectRoot, 'src/lib/paged_toc.ts'),
  'src/lib/paged_tables': path.join(projectRoot, 'src/lib/paged_tables.ts'),
  'src/lib/ai_archive/case_index_renderer': path.join(projectRoot, 'src/lib/ai_archive/case_index_renderer.ts'),
  'src/lib/ai_archive/constants': path.join(projectRoot, 'src/lib/ai_archive/constants.ts'),
  'src/lib/ai_archive/inference': path.join(projectRoot, 'src/lib/ai_archive/inference.ts'),
  'src/lib/ai_archive/instruction_structure_renderer': path.join(projectRoot, 'src/lib/ai_archive/instruction_structure_renderer.ts'),
  'src/lib/ai_archive/manifest': path.join(projectRoot, 'src/lib/ai_archive/manifest.ts'),
  'src/lib/ai_archive/readme_renderer': path.join(projectRoot, 'src/lib/ai_archive/readme_renderer.ts'),
  'src/lib/ai_archive/renderers': path.join(projectRoot, 'src/lib/ai_archive/renderers.ts'),
  'src/lib/ai_archive/start_here_renderer': path.join(projectRoot, 'src/lib/ai_archive/start_here_renderer.ts'),
  'src/lib/ai_archive/team_instruction': path.join(projectRoot, 'src/lib/ai_archive/team_instruction.ts'),
  'src/lib/ai_archive/utils': path.join(projectRoot, 'src/lib/ai_archive/utils.ts'),
  'src/lib/ai_archive/warnings_renderer': path.join(projectRoot, 'src/lib/ai_archive/warnings_renderer.ts'),
  'src/web/document_title': path.join(projectRoot, 'src/web/document_title.ts'),
  'src/web/markdown_normalizer': path.join(projectRoot, 'src/web/markdown_normalizer.ts'),
  'src/web/download': path.join(projectRoot, 'src/web/download.ts'),
  [pdfEntryId]: path.join(projectRoot, 'src/web/app.ts'),
  [draftingEntryId]: path.join(projectRoot, 'src/web/drafting.ts'),
  'src/web/zip': path.join(projectRoot, 'src/web/zip.ts'),
  [archiveEntryId]: path.join(projectRoot, 'src/web/archive.ts'),
  [stampEntryId]: path.join(projectRoot, 'src/web/stamp.ts'),
  [faxEntryId]: path.join(projectRoot, 'src/web/fax.ts')
};

const templateCatalog = requireTs(moduleFiles['src/lib/template_catalog']);
const draftingKit = requireTs(path.join(projectRoot, 'src/lib/drafting_kit.ts'));

// pdf-lib は stamp.html が unpkg から読み込む（window.PDFLib）。bundle の中の require('pdf-lib') をそれに向ける
const virtualModules = {
  'pdf-lib': 'module.exports = window.PDFLib || {};'
};

function normalizeModuleId(value) {
  return value.replace(/\\/g, '/').replace(/\.(ts|js)$/, '');
}

function jsString(value) {
  return JSON.stringify(value);
}

function normalizeNewlines(value) {
  return String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * 元のファイルを文字として読む。改行は LF にそろえる。
 * Windows の作業フォルダでは同じファイルが CRLF のことも LF のこともあり、そのまま埋め込むと、
 * 元が変わっていないのに出力が変わる（JSON の中の \r\n は git も直さない）。
 */
function readText(filePath) {
  return normalizeNewlines(fs.readFileSync(filePath, 'utf-8'));
}

/**
 * 出力を LF で書く。中身が今のファイルと同じなら書かない（改行が CRLF か LF かだけの違いも同じとみなす）。
 * git が CRLF で取り出したファイルを LF で書き直すと、中身が同じでも git status に変更として出るため。
 */
function writeTextIfChanged(filePath, content) {
  const next = normalizeNewlines(content);
  if (fs.existsSync(filePath) && normalizeNewlines(fs.readFileSync(filePath, 'utf-8')) === next) {
    return false;
  }
  fs.writeFileSync(filePath, next, 'utf-8');
  return true;
}

function writeOutput(relativePath, content, verb = 'built') {
  const changed = writeTextIfChanged(path.join(webDir, relativePath), content);
  console.log(`[web] ${verb} web/${relativePath}${changed ? '' : '（変更なし）'}`);
}

function extractMarkdownSection(markdown, heading) {
  const lines = normalizeNewlines(markdown).split('\n');
  const startIndex = lines.findIndex(line => line.trim() === heading);
  if (startIndex < 0) return null;

  const sectionLines = [];
  for (let index = startIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (/^##\s+/.test(line.trim())) break;
    sectionLines.push(line);
  }

  return sectionLines.join('\n').trim();
}

function buildVirtualTeamArchiveInstructionContent(sourceContent) {
  const sourceText = normalizeNewlines(sourceContent);
  const archiveSection = extractMarkdownSection(sourceText, virtualTeamArchiveSectionHeading);
  if (!archiveSection) return `${sourceText.trim()}\n`;

  return `# 仮想チーム構成\n\n${archiveSection}\n`;
}

fs.mkdirSync(webDir, { recursive: true });
fs.mkdirSync(vendorDir, { recursive: true });

function buildBundle(entryId, selectedModuleFiles, selectedVirtualModules = []) {
  const modulesSource = Object.entries(selectedModuleFiles)
    .map(([id, filePath]) => {
    const code = compileTs(filePath);
    return `${jsString(normalizeModuleId(id))}: function(require, module, exports) {\n${code}\n}`;
  })
  .concat(selectedVirtualModules.map(id => `${jsString(id)}: function(require, module, exports) {\n${virtualModules[id]}\n}`))
  .join(',\n');

  return `// Generated by scripts/build_web.js. Do not edit directly.
(function () {
  var modules = {
${modulesSource}
  };
  var cache = {};
  function resolve(from, request) {
    if (request.charAt(0) !== '.') return request;
    var parts = from.split('/');
    parts.pop();
    var raw = parts.concat(request.split('/'));
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var part = raw[i];
      if (!part || part === '.') continue;
      if (part === '..') out.pop();
      else out.push(part);
    }
    return out.join('/').replace(/\\.(js|ts)$/, '');
  }
  function load(id) {
    if (cache[id]) return cache[id].exports;
    if (!modules[id]) throw new Error('Module not found: ' + id);
    var module = { exports: {} };
    cache[id] = module;
    modules[id](function (request) { return load(resolve(id, request)); }, module, module.exports);
    return module.exports;
  }
  load(${jsString(entryId)});
}());
`;
}

function readTemplateSources() {
  const templatesDir = path.join(projectRoot, 'src/templates');
  return fs.readdirSync(templatesDir)
    .filter(name => name.endsWith('.md'))
    .sort()
    .map(name => ({ fileName: name, markdown: readText(path.join(templatesDir, name)) }));
}

function readDraftingData() {
  const rulesPath = path.join(projectRoot, 'src/base/court_doc_rules.md');
  const sources = readTemplateSources();
  const byName = new Map(sources.map(source => [source.fileName, source]));
  const templates = templateCatalog.sortTemplateNames(sources.map(source => source.fileName))
    .map(name => {
      const parsed = templateCatalog.splitTemplateAiNotes(byName.get(name).markdown);
      return {
        id: name,
        name: templateCatalog.templateDisplayName(name),
        group: templateCatalog.getTemplateGroup(name),
        content: parsed.content,
        aiNotes: parsed.aiNotes
      };
    });

  // 作った日時は入れない（入れると、元が変わらなくても作り直すたびに出力が変わる）
  return {
    rules: readText(rulesPath),
    templates
  };
}

function readArchiveData() {
  const baseDir = path.join(projectRoot, 'src/base');
  const sources = readTemplateSources();
  const instructions = [
    {
      displayPath: 'instructions/00_START_HERE.md',
      content: draftingKit.buildStartHere(sources.map(source => source.fileName), 'archive'),
      isCommonRules: false,
      isWorkflowGuide: true,
      isTeamGuide: false
    }
  ];

  const virtualTeamInstructionPath = path.join(projectRoot, 'docs', virtualTeamInstructionFileName);
  if (fs.existsSync(virtualTeamInstructionPath)) {
    instructions.push({
      displayPath: `instructions/${virtualTeamInstructionFileName}`,
      content: buildVirtualTeamArchiveInstructionContent(readText(virtualTeamInstructionPath)),
      isCommonRules: false,
      isWorkflowGuide: false,
      isTeamGuide: true
    });
  }

  const ruleFiles = draftingKit.buildRuleInstructionFiles({
    rules: readText(path.join(baseDir, 'court_doc_rules.md')),
    sample: readText(path.join(baseDir, 'sample.md')),
    templates: sources
  });
  for (const file of ruleFiles) {
    instructions.push({
      displayPath: `instructions/${file.name}`,
      content: file.content,
      isCommonRules: file.name === 'sample.md',
      isWorkflowGuide: false,
      isTeamGuide: false
    });
  }

  return {
    instructions
  };
}

writeOutput('app.js', buildBundle(pdfEntryId, {
  'src/base/court_markdown': moduleFiles['src/base/court_markdown'],
  'src/base/court_check': moduleFiles['src/base/court_check'],
  'src/lib/ai_archive/inference': moduleFiles['src/lib/ai_archive/inference'],
  'src/lib/ai_archive/constants': moduleFiles['src/lib/ai_archive/constants'],
  'src/lib/ai_archive/utils': moduleFiles['src/lib/ai_archive/utils'],
  'src/lib/template_catalog': moduleFiles['src/lib/template_catalog'],
  'src/lib/paged_toc': moduleFiles['src/lib/paged_toc'],
  'src/lib/paged_tables': moduleFiles['src/lib/paged_tables'],
  'src/web/document_title': moduleFiles['src/web/document_title'],
  'src/web/markdown_normalizer': moduleFiles['src/web/markdown_normalizer'],
  [pdfEntryId]: moduleFiles[pdfEntryId]
}));
writeOutput('drafting.js', buildBundle(draftingEntryId, {
  'src/lib/template_catalog': moduleFiles['src/lib/template_catalog'],
  [draftingEntryId]: moduleFiles[draftingEntryId]
}));
writeOutput('drafting-data.js', `window.HOUHI_DRAFTING_DATA = ${JSON.stringify(readDraftingData())};\n`);
writeOutput('archive.js', buildBundle(archiveEntryId, {
  'src/lib/ai_archive/case_index_renderer': moduleFiles['src/lib/ai_archive/case_index_renderer'],
  'src/lib/ai_archive/constants': moduleFiles['src/lib/ai_archive/constants'],
  'src/lib/ai_archive/inference': moduleFiles['src/lib/ai_archive/inference'],
  'src/lib/ai_archive/instruction_structure_renderer': moduleFiles['src/lib/ai_archive/instruction_structure_renderer'],
  'src/lib/ai_archive/manifest': moduleFiles['src/lib/ai_archive/manifest'],
  'src/lib/ai_archive/readme_renderer': moduleFiles['src/lib/ai_archive/readme_renderer'],
  'src/lib/ai_archive/renderers': moduleFiles['src/lib/ai_archive/renderers'],
  'src/lib/ai_archive/start_here_renderer': moduleFiles['src/lib/ai_archive/start_here_renderer'],
  'src/lib/ai_archive/team_instruction': moduleFiles['src/lib/ai_archive/team_instruction'],
  'src/lib/ai_archive/utils': moduleFiles['src/lib/ai_archive/utils'],
  'src/lib/ai_archive/warnings_renderer': moduleFiles['src/lib/ai_archive/warnings_renderer'],
  'src/web/download': moduleFiles['src/web/download'],
  'src/web/zip': moduleFiles['src/web/zip'],
  [archiveEntryId]: moduleFiles[archiveEntryId]
}));
writeOutput('archive-data.js', `window.HOUHI_ARCHIVE_DATA = ${JSON.stringify(readArchiveData())};\n`);
writeOutput('stamp.js', buildBundle(stampEntryId, {
  'src/lib/stamp_core': moduleFiles['src/lib/stamp_core'],
  'src/web/download': moduleFiles['src/web/download'],
  'src/web/zip': moduleFiles['src/web/zip'],
  [stampEntryId]: moduleFiles[stampEntryId]
}, ['pdf-lib']));
writeOutput('fax.js', buildBundle(faxEntryId, {
  'src/web/download': moduleFiles['src/web/download'],
  [faxEntryId]: moduleFiles[faxEntryId]
}));
writeOutput('court.css', readText(path.join(projectRoot, 'src/base/style.css')), 'copied');
writeOutput(
  'vendor/paged.polyfill.min.js',
  fs.readFileSync(path.join(projectRoot, 'node_modules/pagedjs/dist/paged.polyfill.min.js'), 'utf-8'),
  'copied'
);

buildAiKits({ outDir: path.join(webDir, 'downloads') });
