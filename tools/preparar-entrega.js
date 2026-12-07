'use strict';

// Exporta fontes autorizados; nunca usa a pasta de operação como repositório.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const selected = [
  'README.md', '.gitignore', 'package.json', 'package-lock.json',
  'config.example.js', 'config.local.example.json',
  'index.js', 'iniciar-agendado.ps1', 'INFORMAR_POSICAO.cmd',
  'tests/fixture-tracking.html'
];
const directories = {
  lib: /\.js$/, services: /\.js$/, parsers: /\.js$/,
  AppsScript: /\.(gs|html)$/, tests: /\.js$/, tools: /\.js$/, docs: /\.md$/
};

function readRegular(relative) {
  const file = path.join(root, relative);
  if (!fs.lstatSync(file).isFile()) throw Error(`Não é arquivo regular: ${relative}`);
  return fs.readFileSync(file, 'utf8');
}

function localSecrets() {
  const file = path.join(root, 'config.local.json');
  if (!fs.existsSync(file)) return [];
  const values = [];
  function visit(value) {
    if (typeof value === 'string' && value.length >= 6) values.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  }
  visit(JSON.parse(readRegular('config.local.json')));
  return values;
}

function anonymizeExamples(content) {
  // Mantém o formato e as relações dos testes, sem identificar a frota real.
  const prefixes = ['CTA','GCV','HPE','MUK','PLY','PQU','QJS','QWI','RGO','RGU','SAB','TNK','TNM','TNT'];
  prefixes.forEach((prefix, index) => {
    const fictional = 'ZX' + String.fromCharCode(65 + index);
    content = content.replace(new RegExp('\\b' + prefix + '(?=[ -]?\\d)', 'gi'), value => value === value.toLowerCase() ? fictional.toLowerCase() : fictional);
  });
  const people = [
    ['MOTORISTA EXEMPLO A', 'MOTORISTA EXEMPLO A'],
    ['Operador Exemplo', 'Operador Exemplo'], ['Contato Fiscal Exemplo', 'Contato Fiscal Exemplo'],
    ['Motorista Exemplo B', 'Motorista Exemplo B'], ['MOTORISTA EXEMPLO C', 'MOTORISTA EXEMPLO C'],
    ['Motorista Exemplo C', 'Motorista Exemplo C'], ['MOTORISTA EXEMPLO D', 'MOTORISTA EXEMPLO D'],
    ['Motorista Exemplo E', 'Motorista Exemplo E'], ['Motorista Exemplo F', 'Motorista Exemplo F']
  ];
  for (const [original, replacement] of people) content = content.split(original).join(replacement);
  return content.replace(/-8\.684207/g, '-8.000001').replace(/-35\.580800/g, '-35.000001');
}

function prepare() {
  for (const [dir, extension] of Object.entries(directories)) {
    const directory = path.join(root, dir);
    if (!fs.lstatSync(directory).isDirectory()) throw Error(`Diretório inválido: ${dir}`);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error(`Link simbólico recusado: ${dir}/${entry.name}`);
      if (entry.isFile() && extension.test(entry.name)) selected.push(`${dir}/${entry.name}`);
    }
  }
  const source = readRegular('AppsScript/Code.gs');
  const match = source.match(/MONITOR_SOURCE_ID:\s*'([^']+)'/);
  if (!match) throw Error('Não foi possível localizar MONITOR_SOURCE_ID para revisar a exportação.');
  const secrets = localSecrets();
  const prepared = selected.sort().map(file => {
    let content = readRegular(file);
    if (file === 'AppsScript/Code.gs') {
      content = content.replace(/MONITOR_SOURCE_ID:\s*'[^']+'/, "MONITOR_SOURCE_ID: 'COLE_AQUI_ID_PLANILHA_MONITORAMENTO'");
    }
    content = anonymizeExamples(content);
    if (match[1] !== 'COLE_AQUI_ID_PLANILHA_MONITORAMENTO' && content.includes(match[1])) {
      throw Error(`ID de planilha local encontrado em ${file}; revisar antes de exportar.`);
    }
    if (secrets.some(value => content.includes(value))) throw Error(`Valor privado local encontrado em ${file}; exportação interrompida.`);
    const patterns = [
      /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
      /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
      /https:\/\/script\.google\.com\/macros\/s\/(?!COLE_AQUI)[A-Za-z0-9_-]+\/exec/,
      /[?&](?:key|token)=[A-Za-z0-9_-]{24,}/
    ];
    if (patterns.some(pattern => pattern.test(content))) throw Error(`Padrão sensível encontrado em ${file}; revisar antes de exportar.`);
    return { file, content };
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destination = path.join(root, `entrega-github-${stamp}`);
  fs.mkdirSync(destination); // Sem recursive: recusa destino já existente.
  const manifest = [];
  for (const { file, content } of prepared) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' });
    manifest.push({ file, sha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex') });
  }
  fs.writeFileSync(path.join(destination, 'MANIFESTO-ENTREGA.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    reviewRequired: true,
    note: 'Revisar dados pessoais, exemplos e autorização antes de publicação pública. Segredos e dados de produção não são parte da entrega Git.',
    files: manifest
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`Pacote para revisão: ${destination}`);
  console.log(`${manifest.length} arquivos e manifesto. Configuração de produção preservada. Nenhum envio ao GitHub realizado.`);
  return destination;
}

if (require.main === module) {
  try { prepare(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { prepare };
