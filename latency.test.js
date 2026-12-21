const {test} = require('node:test')
const assert = require('node:assert/strict')
const {target,normalize,request,median,csvCell,escapeText} = require('./latency.js')
const probe = {lamb:{lat:-73.58781,long:45.50884},serv:{lat:45.5,long:-73.57},time:{tfb:85.91,total:299.85,wait:0}}
test('legacy URL encoding and safe inputs',()=>{
  assert.equal(target('www.serverlatency.com').key,'1www.serverlatency.com')
  assert.equal(target('http://example.org/a/b').key,'0example.org__a__b')
  for (const value of ['https://u:p@example.org','example.org?q=1','file:///test','example.org/a__b','127.0.0.1']) assert.throws(()=>target(value))
})
test('match by probe, independent of response order and repeated labels',()=>{
  const other = {...probe,lamb:{lat:3.8184,long:50.4491}}
  const a = normalize([probe,null,other])
  const b = normalize([other,probe])
  assert.equal(a.omitted,1)
  assert.equal(a.rows.size,2)
  const first = [...a.rows.values()][0]
  assert.equal(first.name,'Montreal')
  assert.equal(first.dest.long,-73.57)
  assert.equal(first.time.wait,0)
  assert.equal(first.time.dns,null)
  assert.equal(b.rows.get(first.id).time.tfb,85.91)
  assert.throws(()=>normalize([]))
})
test('statistics exclude missing values, preserve zero',()=>{
  assert.equal(median([0,8,null]),4)
  assert.equal(median([null]),null)
  assert.equal(median([5,9,1]),5)
})
test('escape HTML and CSV',()=>{
  assert.equal(escapeText('<img>'),'&lt;img&gt;')
  assert.equal(csvCell('=1+1'),'"\'=1+1"')
  assert.equal(csvCell('a"b'),'"a""b"')
})
test('GET contract and failure handling',async t=>{
  const fetchMock = t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://90x6smwna9.execute-api.us-east-1.amazonaws.com/prod/1example.org')
    return {ok:true,json:async()=>[probe]}
  })
  assert.equal((await request(target('example.org'))).rows.size,1)
  fetchMock.mock.mockImplementation(async()=>({ok:false,status:502}))
  await assert.rejects(request(target('example.org')),/502/)
})
