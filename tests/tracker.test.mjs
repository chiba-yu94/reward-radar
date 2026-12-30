import test from 'node:test';
import assert from 'node:assert/strict';
import {today,daysLeft,state,entry,trackerSource,hasListing,stats,encode,decode,csv} from '../site/tracker-data.mjs';

const date = '2025-01-06'; // Monday
const make = (values={}) => entry({id:'one',title:'試し',status:'未応募',result:'未発表',frequency:'1回のみ',...values});

test('JST midnight, deadline day, past, 3 and 7 day cutoffs', () => {
  assert.equal(today(Date.parse('2025-01-05T14:59:59Z')),'2025-01-05');
  assert.equal(today(Date.parse('2025-01-05T15:00:00Z')),date);
  assert.equal(daysLeft(make(),date),Infinity);
  for (const [deadline,days,tone] of [['05',-1,'past'],['06',0,'urgent'],['09',3,'urgent'],['10',4,'soon'],['13',7,'soon'],['14',8,'normal']]) {
    const s = state(make({deadline:'2025-01-'+deadline}),date);
    assert.equal(s.days,days);
    assert.equal(s.tone,tone);
    assert.equal(s.due,days >= 0);
  }
});

test('daily resets at midnight and weekly Monday; never prompt for skipped or finished rows', () => {
  for (const frequency of ['毎日','毎週','1回のみ']) {
    const row = make({status:'応募済み',last:'2025-01-05',frequency});
    assert.equal(state(row,row.last).due,false);
    assert.equal(state(row,date).due,frequency !== '1回のみ');
    assert.equal(state({...row,last:date},'2025-01-07').due,frequency === '毎日');
    assert.equal(state({...row,result:'落選'},date).due,false);
  }
  assert.equal(state(make({status:'見送り'}),date).due,false);
});

test('count unique applied campaigns and use only announced results for win rate', () => {
  const applied = {status:'応募済み',last:date};
  assert.equal(stats([],date).rate,'—');
  assert.deepEqual(stats([make({...applied,result:'当選',amount:'1000'}),make({...applied,result:'落選',amount:'500'}),
    make({...applied,frequency:'毎週'}),make({deadline:date})],date),
    {applied:3,wins:1,rate:'50%',value:1000,closing:1,due:1});
});

test('JSON restores validated data and refuses invalid, duplicate or unsafe records', () => {
  const row = make({url:'https://example.org/',memo:'日本語\n二行目',source:'round-1'});
  assert.deepEqual(decode(encode([row])),[row]);
  for (const raw of ['{','null','{}',encode([row,row]),encode([row,{...row,id:'two'}])]) assert.throws(()=>decode(raw));
  for (const change of [{title:' '},{status:'maybe'},{deadline:'2025-02-29'},{amount:'-10'},{result:'当選'},
    {id:{}},{memo:[]},{source:'../bad'},{url:'javascript:alert(1)'},{url:'data:text/html,a'},{url:'https://foo@bar.com'}]) {
    assert.throws(()=>decode(encode([{...row,...change}])));
  }
});

test('CSV uses UTF-8 BOM and CRLF, quotes commas, newlines and quotes, and neutralizes formulas', () => {
  for (const input of ['=1+1','+2','-3','@a','＠a','  \t=1','\u200b=1','＝1']) {
    const output = csv([make({title:input,memo:'日本語,"\n続き'})]);
    assert.ok(output.startsWith('\uFEFF"懸賞名"'));
    assert.ok(output.includes("\r\n\"'"));
    assert.ok(output.endsWith('"日本語,""\n続き"\r\n'));
  }
});

test('tracker identifies a campaign within a round across clicks and JSON restores', () => {
  const listing = (id,round_id) => make({id,source:trackerSource({id,round_id}),url:'https://example.org/'+id});
  const first = listing('moranbong','december-2026');
  const second = listing('yamagata','december-2026');
  const next = {...listing('moranbong','january-2027'),id:'record-3'};
  assert.equal(hasListing([first],second),false);
  assert.equal(hasListing([first],next),false);
  const saved = decode(encode([first,second,next]));
  assert.deepEqual(saved,[first,second,next]);
  assert.equal(hasListing(saved,{...first,url:'https://example.org/changed'}),true);
  assert.throws(()=>decode(encode([...saved,{...first,id:'another'}])),/重複/);
  assert.equal(trackerSource({id:'single'}),'single:single');
  for (const source of ['a:',':b','a:b:c']) assert.throws(()=>make({source}));
});

test('legacy round-only backups require the same URL to match a new listing', () => {
  const old = make({source:'december-2026',url:'https://example.org/a'});
  const saved = decode(encode([old]));
  assert.equal(hasListing(saved,{source:'a:december-2026',url:old.url}),true);
  assert.equal(hasListing(saved,{source:'b:december-2026',url:'https://example.org/b'}),false);
  assert.equal(hasListing(saved,{source:'a:january-2027',url:old.url}),false);
});
