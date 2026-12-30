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
  function run(status,code,options=[],verify=()=>{}) {
    const result = spawnSync(process.execPath,[...options,cli,'--json',root],{encoding:'utf8'})
    assert.equal(result.status,status,result.stderr+result.stdout)
    assert.ok(!result.stdout.includes('SECRET'))
    const report = JSON.parse(result.stdout)
    assert.equal(report.exitCode,status)
    if (code) assert.ok(report.issues.some(i=>i.code===code),result.stdout)
    verify(report)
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
  const {write,run,root,dir}=fixture(t,{...pkg,keywords:['yunzai'],imports:{'#a':'./token'},bin:'token',types:'config.json',browser:'./.env',files:['index.js','.env','token','config.json']})
  write('index.js',"require('fs').writeFileSync(__dirname+'/ran','')")
  for (const file of ['.env','token','config.json']) write(file,'SECRET')
  const hook=join(dir,'audit.cjs')
  fs.writeFileSync(hook,`const fs=require('node:fs'), read=fs.readFileSync
    fs.readFileSync=function(file,...args){
      if(String(file).startsWith(process.argv.at(-1)+require('node:path').sep) && file!==require('node:path').join(process.argv.at(-1),'package.json')) process.exit(89)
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
  ['MISSING',{exports:{'.':{import:'./a.js'}}}]
]) test(code,t=>fixture(t,data).run(['UNKNOWN','CONDITION'].includes(code)?1:2,code))
for (const name of ['package.json','sub']) test('link '+name,t=>{
  const {dir,root,run}=fixture(t,name==='sub'?{main:'sub/a.js'}:null)
  fs.symlinkSync(dir,join(root,name),process.platform==='win32'?'junction':'dir')
  run(2,'LINK')
})
test('one explicit root',()=>{
  for (const args of [[],['.','.']])
    assert.equal(spawnSync(process.execPath,[cli,...args]).status,2)
})

function exportsFixture(t, targets) {
  const f = fixture(t,{...pkg,main:undefined,exports:targets})
  f.write('ok.js','throw Error("SECRET")')
  return f
}

test('root conditions and explicit exclusion', t => {
  exportsFixture(t,{node:{import:'./ok.js',require:'./ok.js'},default:null}).run(0)
  exportsFixture(t,{'.':'./ok.js','./SECRET':null}).run(0)
})
test('missing branch located without leaking subpath', t => {
  exportsFixture(t,{'.':'./ok.js','./SECRET':{node:{require:'./SECRET.js'}}})
    .run(2,'MISSING',[],r=>assert.match(r.issues[0].field,/#2 node require$/))
})
test('fallback candidates do not individually fail', t => {
  for (const entries of [
    ['./absent.js','./ok.js'],['./ok.js','./absent.js'],
    ['./absent.js',null],['./absent.js','./*.js'],
    [{import:'./absent.js'},{SECRET:'./other.js'}]
  ]) exportsFixture(t,entries).run(1,'MISSING')
})
test('all static alternatives missing', t => {
  exportsFixture(t,{import:['./absent.js',['./no.js']],require:'./ok.js'})
    .run(2,'MISSING',[],r=>assert.equal(r.issues.filter(i=>i.level==='error').length,1))
})
test('unknown condition, pattern, shadowed default', t => {
  exportsFixture(t,{SECRET:'./SECRET.js'}).run(1,'CONDITION')
  exportsFixture(t,{default:'./ok.js',import:'./missing.js'}).run(1,'MISSING')
  for (const path of ['./*.js','./a?x','./a#x','./%2e%2e/a','./a\\file.js'])
    exportsFixture(t,{import:path}).run(1,'PATTERN')
})
test('optional branches still enforce boundaries', t => {
  for (const value of ['../SECRET','./a/../SECRET','C:\\SECRET','./..\\SECRET','/SECRET'])
    exportsFixture(t,['./ok.js',{SECRET:value}]).run(2,'BOUNDARY')
  const {dir,root,run}=exportsFixture(t,['./ok.js','./link/file.js'])
  fs.symlinkSync(dir,join(root,'link'),process.platform==='win32'?'junction':'dir')
  run(2,'LINK')
})
test('depth and output limits', t => {
  let tree='./SECRET.js'
  for(let i=0;i<1000;i++) tree={node:tree}
  exportsFixture(t,tree).run(1,'LIMIT')
  exportsFixture(t,Array(5000).fill('./SECRET.js')).run(1,'LIMIT',[],r=>{
    assert.ok(r.issues.length<=128)
  })
})

function filesFixture(t,files) {
  const f=fixture(t,{...pkg,files})
  f.write('index.js')
  return f
}
test('files accepts literal files, directories and empty lists',t=>{
  filesFixture(t,[]).run(0)
  const f=filesFixture(t,['./index.js','docs/','./docs','docs/SECRET.txt'])
  fs.mkdirSync(join(f.root,'docs'))
  f.write('docs/SECRET.txt','SECRET')
  f.run(0)
})
test('files uses bundle-relative paths and indexed hints',t=>{
  const f=filesFixture(t,['package.json'])
  fs.mkdirSync(join(f.root,'bundle'))
  f.write('bundle/package.json',JSON.stringify({...pkg,files:['index.js','SECRET']}))
  f.write('bundle/index.js')
  f.run(1,'MISSING',[],r=>assert.deepEqual(r.issues.map(i=>i.field),['bundle/package.json → files[1]']))
})
test('files rejects invalid shapes',t=>{
  for (const v of [null,{},'SECRET']) filesFixture(t,v).run(2,'FILES')
  filesFixture(t,[null,false,1,{},[],'',' ','a\0b']).run(2,'PATH',[],r=>assert.equal(r.issues.length,8))
})
test('files skips patterns and special paths',t=>{
  const entries=['*.js','!SECRET','[ab]','{x,y}','@(x|y)','docs\\SECRET','.npmignore']
  filesFixture(t,entries).run(1,'PATTERN',[],r=>{
    assert.equal(r.issues.length,entries.length)
    assert.ok(r.issues.every(i=>i.code==='PATTERN'))
  })
})
test('files enforces POSIX and Windows boundaries',t=>{
  const entries=['../SECRET','/SECRET','C:\\SECRET','\\\\host\\SECRET','x\\..\\SECRET','./../SECRET']
  filesFixture(t,entries).run(2,'BOUNDARY',[],r=>{
    assert.equal(r.issues.length,entries.length)
    assert.ok(r.issues.every(i=>i.code==='BOUNDARY'))
  })
})
test('files refuses links at any segment',t=>{
  const f=filesFixture(t,['link','link/SECRET'])
  fs.symlinkSync(f.dir,join(f.root,'link'),process.platform==='win32'?'junction':'dir')
  f.run(2,'LINK',[],r=>assert.deepEqual(r.issues.map(i=>i.code),['LINK','LINK']))
})
test('files bounds work and diagnostics',t=>{
  filesFixture(t,['x/'.repeat(129),'a'.repeat(4097),...Array(3000).fill('SECRET')])
    .run(1,'LIMIT',[],r=>{
      assert.equal(r.issues.length,129)
      assert.equal(r.issues.filter(i=>i.code==='LIMIT').length,3)
    })
})

function targetsFixture(t,targets) {
  const f=fixture(t,{...pkg,...targets})
  f.write('index.js')
  return f
}
test('package targets accept files and extensionless bin commands',t=>{
  const f=targetsFixture(t,{bin:{SECRET:'cli',other:'./index.js'},types:'app.d.ts',typings:'./app.d.ts',browser:'web.js'})
  for (const file of ['cli','app.d.ts','web.js']) f.write(file,'SECRET')
  f.run(0)
  targetsFixture(t,{bin:'index.js'}).run(0)
})
test('missing build outputs are indexed hints',t=>{
  targetsFixture(t,{bin:{SECRET:'SECRET'},types:'SECRET.d.ts',typings:'./SECRET.d.ts',browser:'web.js'})
    .run(1,'MISSING',[],r=>assert.deepEqual(r.issues.map(i=>i.field.split(' → ')[1]),['bin #1','types','typings','browser']))
})
test('bundle targets resolve relative to bundle',t=>{
  const f=targetsFixture(t,{})
  fs.mkdirSync(join(f.root,'bundle'))
  f.write('bundle/package.json',JSON.stringify({...pkg,main:'app.js',bin:'index.js'}))
  f.write('bundle/app.js')
  f.run(1,'MISSING',[],r=>assert.equal(r.issues[0].field,'bundle/package.json → bin'))
})
test('malformed declarations and directories',t=>{
  targetsFixture(t,{bin:{SECRET:42,'':'index.js'},types:[],typings:null,browser:true})
    .run(2,'BIN',[],r=>assert.equal(r.issues.length,5))
  targetsFixture(t,{bin:[]}).run(2,'PATH')
  targetsFixture(t,{bin:'./'}).run(2,'FILE')
})
test('browser substitutions and uncertain module semantics',t=>{
  targetsFixture(t,{browser:{'./SECRET':false,dep:'@SECRET/lib',complex:{a:'../SECRET'}}})
    .run(1,'MAPPING',[],r=>assert.equal(r.issues.length,1))
  targetsFixture(t,{browser:'node:SECRET',types:'@SECRET/pkg/index.d.ts',typings:'SECRET'})
    .run(1,'RESOLVE',[],r=>assert.ok(r.issues.every(i=>i.code==='RESOLVE')))
})
test('target boundaries, including links and Windows paths',t=>{
  const f=targetsFixture(t,{bin:{SECRET:'link/SECRET'},types:'..\\SECRET',typings:'/SECRET',browser:'C:\\SECRET'})
  fs.symlinkSync(f.dir,join(f.root,'link'),process.platform==='win32'?'junction':'dir')
  f.run(2,'LINK',[],r=>assert.deepEqual(r.issues.map(i=>i.code),['LINK','BOUNDARY','BOUNDARY','BOUNDARY']))
  targetsFixture(t,{browser:'../SECRET'}).run(2,'BOUNDARY')
})
test('bounded command list',t=>{
  const bin=Object.fromEntries(Array.from({length:1000},(_,i)=>['SECRET'+i,'SECRET']))
  targetsFixture(t,{bin}).run(1,'LIMIT',[],r=>assert.equal(r.issues.length,129))
})

test('local imports, exclusions and nested conditions',t=>{
  targetsFixture(t,{imports:{'#SECRET':{node:{import:'./index.js',require:'./index.js'},default:null},'#disabled':null}}).run(0)
  targetsFixture(t,{imports:{'#SECRET':{node:{import:'./SECRET.js'},default:'external'}}})
    .run(1,'MISSING',[],r=>assert.equal(r.issues[0].field,'package.json → imports #1 node import'))
})
test('imports never resolve external dependencies, aliases or patterns',t=>{
  const f=targetsFixture(t,{imports:{'#dep':'@SECRET/pkg','#alias':'#dep','#a/*':'./lib/*.js','#other':['./index.js','SECRET']}})
  f.run(1,'RESOLVE',[],r=>assert.ok(r.issues.every(i=>['RESOLVE','PATTERN'].includes(i.code))))
})
test('imports and exports have different external and missing rules',t=>{
  targetsFixture(t,{imports:{'#a':'SECRET'},exports: 'SECRET'}).run(2,'EXPORT')
  targetsFixture(t,{imports:{'#a':['./SECRET.js']},exports:'./SECRET.js'})
    .run(2,'MISSING',[],r=>assert.deepEqual(r.issues.filter(i=>i.code==='MISSING').map(i=>i.level),['error','hint']))
})
test('imports protect optional paths and links',t=>{
  const f=targetsFixture(t,{imports:{'#a':['../SECRET','C:\\SECRET'], '#b':{custom:'./link/SECRET'},'#c/*':'./../SECRET/*'}})
  fs.symlinkSync(f.dir,join(f.root,'link'),process.platform==='win32'?'junction':'dir')
  f.run(2,'LINK',[],r=>assert.equal(r.issues.filter(i=>i.code==='BOUNDARY').length,3))
})
test('bundle imports use the bundle directory',t=>{
  const f=targetsFixture(t,{})
  fs.mkdirSync(join(f.root,'bundle'))
  f.write('bundle/package.json',JSON.stringify({...pkg,main:'app.js',imports:{'#a':'./index.js'}}))
  f.write('bundle/app.js')
  f.run(1,'MISSING',[],r=>assert.equal(r.issues[0].field,'bundle/package.json → imports #1'))
})
test('imports bound depth and malformed keys',t=>{
  let tree='./SECRET.js'
  for(let i=0;i<500;i++) tree={node:tree}
  targetsFixture(t,{imports:{'#a':tree}}).run(1,'LIMIT')
  const imports=Object.fromEntries(Array.from({length:2000},(_,i)=>['SECRET'+i,'./SECRET']))
  targetsFixture(t,{imports}).run(1,'LIMIT',[],r=>assert.ok(r.issues.length<=129))
  targetsFixture(t,{imports:['./SECRET']}).run(1,'MAPPING')
})
