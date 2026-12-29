import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const cli = fileURLToPath(new URL('./doctor.mjs',import.meta.url))
const pkg = {name:'demo',version:'1.0.0',main:'index.js',scripts:{test:'exit 99'}}
const patch = './cordis.patch.yml'
function fixture(t, data) {
  const dir = fs.mkdtempSync(join(tmpdir(),'doctor-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const root = join(dir,'plugin')
  fs.mkdirSync(root)
  const write = (name,body='')=>fs.writeFileSync(join(root,name),body)
  if (data) write('package.json',JSON.stringify(data))
  function run(status,code,options=[]) {
    const result = spawnSync(process.execPath,[...options,cli,'--json',root],{encoding:'utf8'})
    assert.equal(result.status,status,result.stderr+result.stdout)
    assert.ok(!result.stdout.includes('SECRET'))
    const report = JSON.parse(result.stdout)
    assert.equal(report.exitCode,status)
    if (code) assert.ok(report.issues.some(i=>i.code===code),result.stdout)
    return report.projects
  }
  return {dir,root,write,run}
}
test('DSH without main',t=>{
  const {write,run,root}=fixture(t)
  fs.mkdirSync(join(root,'bundle'))
  write('bundle/package.json',JSON.stringify({...pkg,main:undefined,exports:{'.':'./entry.js'},dsh:{bundle:{patch}}}))
  write('bundle/entry.js')
  write('bundle/cordis.patch.yml')
  assert.equal(run(0)[0].type,'DSH')
})
test('Node and read audit',t=>{
  const {write,run,root,dir}=fixture(t,{...pkg,keywords:['yunzai']})
  write('index.js',"require('fs').writeFileSync(__dirname+'/ran','')")
  for (const file of ['.env','token','config.json']) write(file,'SECRET')
  const hook=join(dir,'audit.cjs')
  fs.writeFileSync(hook,`const fs=require('node:fs'), read=fs.readFileSync
    fs.readFileSync=function(file,...args){
      if(String(file).startsWith(process.argv.at(-1)+'/') && file!==process.argv.at(-1)+'/package.json') process.exit(89)
      return read(file,...args)
    }`)
  assert.match(run(0,null,['--require',hook])[0].type,/Yunzai/)
  assert.ok(!fs.existsSync(join(root,'ran')))
  assert.match(spawnSync(process.execPath,[cli,root],{encoding:'utf8'}).stdout,/通过/)
})
test('JSON redaction',t=>{
  const {write,run}=fixture(t)
  write('package.json','SECRET{')
  run(2,'JSON')
})
for (const [code,data] of [
  ['MISSING',pkg],['BOUNDARY',{main:'../SECRET'}],['BOUNDARY',{exports:'./a/../../x'}],
  ['PATH',{dsh:{bundle:{patch:''}}}],['UNKNOWN',null],['OBJECT',[]],
  ['CONDITION',{exports:{'.':{import:'./a.js'}}}]
]) test(code,t=>fixture(t,data).run(['UNKNOWN','CONDITION'].includes(code)?1:2,code))
for (const name of ['package.json','sub']) test('link '+name,t=>{
  const {dir,root,run}=fixture(t,name==='sub'?{main:'sub/a.js'}:null)
  fs.symlinkSync(dir,join(root,name),'dir')
  run(2,'LINK')
})
test('one explicit root',()=>{
  for (const args of [[],['.','.']])
    assert.equal(spawnSync(process.execPath,[cli,...args]).status,2)
})
