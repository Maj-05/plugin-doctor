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
function probe(base, value, field, mode = 'entry') {
  const main = mode === 'main'
  const listed = mode === 'files'
  if (!string(value) || value.includes('\0')) {
    report('PATH', field, '需要非空文件路径')
    return
  }
  const parts = value.split(/[\\/]/)
  if (/^([\\/]|[a-z]:)/i.test(value) || parts.includes('..')) {
    report('BOUNDARY', field, '仅接受包内相对路径，禁止上级目录段')
    return
  }
  if (listed && (/^!|[\[\]{}()]|(?:^|\/)\.npmignore(?:\/|$)/.test(value) ||
      parts.some(part => part !== '.' && /[. ]$/.test(part)))) {
    hint('PATTERN', field, '清单模式或特殊路径未解析')
    return
  }
  if (/[*?#%\\:]/.test(value)) {
    hint('PATTERN', field, '模式或特殊路径未解析')
    return
  }
  if (parts.length > 128 || value.length > 4096) {
    hint('LIMIT', field, '路径太长，未检查')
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
    if (listed && stat.isDirectory()) return {file, stat}
    if (stat.isFile() && !/\/(\.)?$/.test(value)) return {file, stat}
    if (listed) hint('FILE', field, '清单路径与目标类型不符')
    else if (main && stat.isDirectory()) hint('DIRECTORY', field, '未解析目录入口')
    else report('FILE', field, '目标不是普通文件')
  } catch (err) {
    if (mode === 'target' && err.code === 'ENOENT') {
      hint('MISSING', field, '目标当前不存在，请核对路径或构建产物')
    } else if (listed && ['ENOENT','ENOTDIR'].includes(err.code)) {
      hint('MISSING', field, '清单路径当前不存在，请核对构建产物')
    } else if (err.code === 'ENOENT') {
      if (mode !== 'optional') {
        if (main && !path.extname(value)) hint('RESOLVE', field, '未推断扩展名')
        else report('MISSING', field, '声明的文件不存在')
      }
    } else report('ACCESS', field, '路径不可访问')
  }
}

// Bound work per manifest. A false return means absence was not proven.
function checkPackageMap(kind, map, base, field) {
  const imports = kind === 'imports'
  if (imports && !object(map)) {
    hint('MAPPING', field(kind), '未识别的导入映射，已跳过')
    return
  }
  let remaining = 128
  let limited = false
  const conditions = new Set(['import','require','node','default','types','node-addons','module-sync'])
  function visit(value, where, depth, optional) {
    if (depth > 12 || remaining === 0) {
      if (!limited) hint('LIMIT', field(kind), '已达到映射遍历限制，部分目标未检查')
      limited = true
      return false
    }
    remaining--
    if (value === null) return false
    if (typeof value === 'string') {
      if (!value.startsWith('./')) {
        const unsafe = /^([\\/]|[a-z]:)/i.test(value) || value.split(/[\\/]/).includes('..')
        if (unsafe) report('BOUNDARY', where, '仅接受包内相对路径')
        else if (imports) hint('RESOLVE', where, '非显式包内目标，未解析')
        else (optional ? hint : report)('EXPORT', where, '导出目标需以 ./ 开头')
        return false
      }
      const start = issues.length
      probe(base, value, where, imports ? 'target' : 'entry')
      const issue = issues[start]
      if (optional && ['MISSING','FILE'].includes(issue?.code)) issue.level = 'hint'
      return !imports && issue?.code === 'MISSING'
    }
    if (Array.isArray(value)) {
      let missing = value.length > 0
      for (let i = 0; i < value.length; i++) {
        if (!visit(value[i], where+'['+i+']', depth+1, true)) missing = false
        if (limited) return false
      }
      if (missing && !optional) report('MISSING', where, '所有静态候选文件均不存在')
      if (!value.length) hint('CONDITION', where, '候选列表为空')
      return missing
    }
    if (!object(value)) {
      hint('CONDITION', where, '未识别的映射值')
      return false
    }
    let index = 0
    let missing = true
    let afterDefault = false
    for (const key in value) {
      if (!Object.hasOwn(value,key)) continue
      index++
      if (imports && depth === 0) {
        const child = where+' #'+index
        const valid = key.startsWith('#') && key.length > 1 && !key.startsWith('#/')
        if (!valid) hint('MAPPING', child, '未识别的导入键，已跳过')
        if (valid && key.includes('*')) hint('PATTERN', child, '未展开导入模式')
        // Count skipped keys too. Keep checking literal targets for unsafe paths.
        visit(valid ? value[key] : null, child, depth+1, key.includes('*'))
        if (limited) return false
        continue
      }
      const subpath = depth === 0 && key.startsWith('.')
      const known = subpath || conditions.has(key)
      const label = conditions.has(key) || ['.','./client','./icon'].includes(key) ? key : '#'+index
      const child = where+' '+label
      if (!known) hint('CONDITION', child, '自定义条件，无法确认是否启用')
      const uncertain = !known || afterDefault || key.includes('*')
      const absent = visit(value[key], child, depth+1, optional || uncertain)
      if (limited) return false
      if (uncertain || !absent) missing = false
      if (key === 'default') afterDefault = true
    }
    if (!index) hint('CONDITION', where, '空映射对象')
    return missing && index > 0
  }
  visit(map, field(kind), 0, false)
}

function checkFiles(files, base, field) {
  if (!Array.isArray(files)) return report('FILES', field('files'), '需要路径数组')
  const limit = 128
  for (let i = 0; i < Math.min(files.length, limit); i++) {
    probe(base, files[i], field('files['+i+']'), 'files')
  }
  if (files.length > limit) hint('LIMIT', field('files'), '只检查前 128 项')
}

function checkPackageTargets(data, base, field) {
  if (object(data.bin)) {
    let count = 0
    for (const name in data.bin) {
      if (!Object.hasOwn(data.bin, name)) continue
      if (count === 128) {
        hint('LIMIT', field('bin'), '只检查前 128 个命令')
        break
      }
      const where = field('bin #'+(++count))
      if (!string(name)) report('BIN', where, '命令名不能为空')
      probe(base, data.bin[name], where, 'target')
    }
  } else if ('bin' in data) {
    probe(base, data.bin, field('bin'), 'target')
  }

  for (const key of ['types','typings','browser']) {
    if (!Object.hasOwn(data,key)) continue
    const value = data[key]
    const where = field(key)
    if (key === 'browser' && object(value)) {
      hint('MAPPING', where, '浏览器替换映射未解析')
      continue
    }
    // Explicit paths must still go through the boundary checks, even without extensions.
    if (string(value) && !value.includes('\0') &&
        !/^([\\/]|[a-z]:|\.([\\/]|$))/i.test(value) && !value.split(/[\\/]/).includes('..') &&
        (/^(@|#|[a-z][\w+.-]*:)/i.test(value) || !path.posix.extname(value))) {
      hint('RESOLVE', where, '可能为模块或隐式入口，未解析')
      continue
    }
    probe(base, value, where, 'target')
  }
}

function inspect(prefix) {
  const label = prefix + 'package.json'
  const target = probe(root, label, label, 'optional')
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
  if ('main' in data) probe(base, data.main, field('main'), 'main')
  checkPackageTargets(data, base, field)
  if ('files' in data) checkFiles(data.files, base, field)
  const exp = data.exports
  if ('exports' in data) checkPackageMap('exports', exp, base, field)
  if ('imports' in data) checkPackageMap('imports', data.imports, base, field)
  const rootExport = object(exp) && Object.keys(exp).some(key => key.startsWith('.')) ? exp['.'] : exp
  if (!('main' in data) && rootExport == null)
    hint('ENTRY', label, '未确认主入口')
  if (string(data.main) && string(rootExport) && path.normalize(data.main)!==path.normalize(rootExport))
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
        if (probe(root,'index.js','index.js','optional')) projects.push({file:'index.js',type:'Node?'})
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
