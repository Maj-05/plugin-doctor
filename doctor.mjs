#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const json = args.includes('--json')
const dirs = args.filter(a => a !== '--json')
const issues = [], projects = []
const report = (code, field, message, level = 'error') =>
  issues.push({level, code, field, message})
const hint = (...args) => report(...args, 'hint')
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const string = v => typeof v === 'string' && v.trim() !== ''
let root

// Never resolve a link, even to decide if the destination is local.
function probe(base, value, field, optional = false, main = false) {
  if (!string(value) || value.includes('\0')) {
    report('PATH', field, '需要非空文件路径')
    return
  }
  const parts = value.split(/[\\/]/)
  if (/^([\\/]|[a-z]:)/i.test(value) || parts.includes('..')) {
    report('BOUNDARY', field, '仅接受包内相对路径，禁止上级目录段')
    return
  }
  if (/[*?#%\\:]/.test(value)) {
    hint('PATTERN', field, '模式或特殊路径未解析')
    return
  }
  let file = base
  try {
    for (const part of parts) {
      if (!part || part === '.') continue
      file = path.join(file, part)
      if (fs.lstatSync(file).isSymbolicLink()) {
        report('LINK', field, '拒绝跟随符号链接')
        return
      }
    }
    const stat = fs.lstatSync(file)
    if (stat.isFile() && !/\/(\.)?$/.test(value)) return {file, stat}
    if (main && stat.isDirectory()) hint('DIRECTORY', field, '未解析目录入口')
    else report('FILE', field, '目标不是普通文件')
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (!optional) {
        if (main && !path.extname(value)) hint('RESOLVE', field, '未推断扩展名')
        else report('MISSING', field, '声明的文件不存在')
      }
    } else report('ACCESS', field, '路径不可访问')
  }
}

function inspect(prefix) {
  const label = prefix + 'package.json'
  const target = probe(root, label, label, true)
  if (!target) return
  if (target.stat.nlink !== 1 || target.stat.size > 1048576)
    return report('LIMIT', label, '拒绝多重硬链接或超过 1 MiB 的元数据')
  let data
  try {
    data = JSON.parse(fs.readFileSync(target.file, 'utf8').replace(/^\uFEFF/, ''))
  } catch (err) {
    return report(err instanceof SyntaxError ? 'JSON' : 'READ', label, '无法读取或解析 JSON')
  }
  if (!object(data)) return report('OBJECT', label, '包元数据必须是对象')
  const base = path.dirname(target.file)
  const field = key => label + ' → ' + key
  const bundle = data.dsh?.bundle
  const dsh = object(bundle) && Object.hasOwn(bundle, 'patch')
  const yunzai = Array.isArray(data.keywords) && data.keywords.includes('yunzai')
  projects.push({file:label, type:dsh ? 'DSH' : yunzai ? 'Node (Yunzai?)' : 'Node'})
  for (const key of ['name','version'])
    if (!string(data[key])) hint('METADATA', field(key), '缺少有效值，请核对发布要求')
  if (dsh) probe(base, bundle.patch, field('dsh.bundle.patch'))
  else if ('dsh' in data) hint('DSH', field('dsh'), '未确认 bundle.patch 格式')
  if ('main' in data) probe(base, data.main, field('main'), false, true)
  const exp = data.exports
  const entries = typeof exp === 'string' ? {'.':exp} : exp
  if (object(entries)) {
    for (const [index, [key, value]] of Object.entries(entries).entries()) {
      const where = field(['.', './client','./icon'].includes(key) ? 'exports '+key : 'exports #'+(index+1))
      if (!key.startsWith('.') || typeof value !== 'string') {
        hint('CONDITION', where, '条件或非字符串导出未解析')
        continue
      }
      if (!value.startsWith('./')) report('EXPORT', where, '导出目标需以 ./ 开头')
      else probe(base, value, where)
    }
  } else if ('exports' in data) hint('CONDITION', field('exports'), '未解析此导出形式')
  if (!('main' in data) && !entries?.['.'])
    hint('ENTRY', label, '未确认主入口')
  if (string(data.main) && string(entries?.['.']) && path.normalize(data.main)!==path.normalize(entries['.']))
    hint('DIFFERENT', label, 'main 与根导出路径不同')
  if (!string(data.scripts?.test)) hint('TEST', label, '未声明 scripts.test')
  return data
}

try {
  if (dirs.length !== 1 || !dirs[0] || dirs[0].startsWith('-') || args.length !== 1 + Number(json))
    report('USAGE','CLI','node doctor.mjs [--json] <目录>')
  else {
    root = path.resolve(dirs[0])
    if (!fs.lstatSync(root).isDirectory()) report('ROOT','CLI','请指定实际目录')
    else {
      const pkg = inspect('')
      const sub = inspect('bundle/')
      if (string(pkg?.version) && string(sub?.version) && pkg.version !== sub.version)
        hint('VERSION','bundle/package.json','根包与子包版本不同，可独立发布')
      if (!projects.length && !issues.length) {
        if (probe(root,'index.js','index.js',true)) projects.push({file:'index.js',type:'Node?'})
        hint('UNKNOWN','CLI','无可确认的包元数据')
      }
    }
  }
} catch { report('ROOT','CLI','无法检查目录') }
const exitCode = issues.some(i => i.level === 'error') ? 2 : issues.length ? 1 : 0
console.log(json ? JSON.stringify({projects, issues, exitCode}) :
  ['Plugin Doctor · 静态检查', ...projects.map(p=>p.file+'  '+p.type),
   ...issues.map(i=>'['+i.level+' '+i.code+'] '+i.field+'  '+i.message),
   ['通过','有提示','有错误'][exitCode]].join('\n'))
process.exitCode = exitCode
