import test from 'node:test';
import assert from 'node:assert/strict';
import {PartyQuiz} from '../party-quiz.mjs';
import {createPartyQuiz} from '../public/party-quiz.js';

const open = {quizId:'song-1',phase:'open',fields:['artist','title'],
  eligiblePlayerIds:['alice','bob'],remainingMs:60000};

test('quiz enrollment includes everyone on several full teams', () => {
  const quiz = new PartyQuiz();
  const entrants = Array.from({length:72}, (_, i) => `participant-${i}`);
  assert(quiz.state({...open, eligiblePlayerIds:entrants}));
  for (const id of entrants) assert(quiz.view(id).eligible);
  assert.equal(quiz.view('spectator').eligible, false);
  assert(quiz.guess(entrants[71], {quizId:open.quizId, requestId:'last', fields:{title:'guess'}}));
  const oversized = Array.from({length:577}, (_, i) => `participant-${i}`);
  assert.equal(new PartyQuiz().state({...open, eligiblePlayerIds:oversized}), false);
});

test('quiz entry deadline is server-monotonic, immutable and independent per identity', () => {
  let now = 220;
  const quiz = new PartyQuiz(() => now);
  assert(quiz.state({...open,answer:{title:'secret'}}));
  assert.equal(quiz.view('alice').answer, undefined);
  assert.equal(quiz.state({quizId:'song-1',phase:'reveal',answer:{title:'secret'}}), false);
  assert.equal(quiz.view('alice').answer, undefined);
  assert.equal(quiz.view('spectator').eligible, false);
  now += 14999;
  const first = {quizId:'song-1',requestId:'one',playerId:'bob',elapsedMs:9,
    fields:{title:' Wrong ', artist:'Correct'}};
  assert.deepEqual(quiz.guess('alice', first), {type:'party.quiz.guess',quizId:'song-1',
    requestId:'one',playerId:'alice',elapsedMs:14999,fields:{artist:'Correct',title:'Wrong'}});
  assert.equal(quiz.guess('alice', first), null);
  assert.equal(quiz.guess('spectator', first), null);
  assert.equal(quiz.result({...first,targetPlayerId:'bob',lockedFields:['artist']}), null);
  assert.deepEqual(quiz.result({...first,targetPlayerId:'alice',lockedFields:['artist']}).lockedFields,['artist']);
  assert.deepEqual(quiz.view('alice').lockedFields, ['artist']);
  assert.deepEqual(quiz.view('bob').lockedFields, []);
  now++;
  assert.equal(quiz.guess('alice',{...first,requestId:'two'}).elapsedMs, 15000);
  assert(quiz.state(open));
  now = 30220;
  assert.deepEqual(quiz.guess('alice',{...first,requestId:'three'}).fields,{title:'Wrong'});
  now = 60220;
  assert.equal(quiz.guess('alice',{...first,requestId:'late'}),null);
  assert.equal(quiz.view('alice').phase,'closed');
  assert(quiz.sealed);
  assert(quiz.state({quizId:'song-1',phase:'reveal',answer:{title:'Secret',artist:'Correct',path:'hidden'}}));
  assert.deepEqual(quiz.view('bob').answer,{title:'Secret',artist:'Correct'});
  assert(quiz.state({quizId:'song-1',phase:'clear'}));
  assert(!quiz.state(open));
});

function makePhone() {
  const makeInput = () => {
    const mark = {};
    const label = {querySelector:() => mark};
    return {value:'',mark,closest:()=>label};
  };
  const elements = {artist:makeInput(),title:makeInput()};
  const status = {}, timer = {}, button = {}, sent = [];
  const form = {elements:{namedItem:key => elements[key]},querySelector:() => button,
    addEventListener(name, listener) { this[name] = () => listener({preventDefault(){}}); }};
  const panel = {querySelector:key => ({form,'[role=timer]':timer,'[role=status]':status})[key],
    parentElement:{classList:{add(){},remove(){}}}};
  let now = 0;
  const phases = [];
  const quiz = createPartyQuiz({panel,send:message => (sent.push(message),true),requestId:()=> 'guess',
    clock:()=>now, onSeal:() => phases.push('sealed'), onUnseal:() => phases.push('unsealed')});
  return {quiz, form, elements, button, status, timer, sent, phases, panel, setNow:value => { now = value; }};
}

test('phone renders private locks, keeps the other field editable and clears the reveal', () => {
  const {quiz, form, elements, button, status, sent, phases, panel, setNow} = makePhone();
  quiz.handle({type:'party.quiz.state',...open,eligible:true,lockedFields:[]});
  assert.equal(button.disabled,true);
  elements.artist.value = 'Correct';
  form.input();
  form.submit();
  assert.deepEqual(sent[0].fields,{artist:'Correct'});
  quiz.handle({type:'party.quiz.result',quizId:'wrong',requestId:'guess',lockedFields:['title']});
  assert.equal(elements.title.disabled,false);
  quiz.handle({type:'party.quiz.result',quizId:open.quizId,requestId:'guess',lockedFields:['artist']});
  assert.equal(elements.artist.disabled,true);
  assert.match(elements.artist.mark.textContent,/Correct/);
  assert.equal(elements.title.disabled,false);
  elements.title.value = 'Another guess';
  form.input();
  setNow(60000);
  form.submit();
  assert.equal(sent.length,1, 'the deadline wins even before the phone timer paints');
  quiz.reset();
  setNow(1000);
  quiz.handle({type:'party.quiz.state',...open,remainingMs:59000,eligible:true,lockedFields:['artist']});
  quiz.handle({type:'party.quiz.result',quizId:open.quizId,requestId:'before-reconnect',lockedFields:['artist','title']});
  assert.equal(elements.title.disabled,true, 'an in-flight lock is restored after reconnect');
  quiz.handle({type:'party.quiz.state',quizId:open.quizId,phase:'reveal',answer:{artist:'Artist',title:'Title'}});
  assert.equal(status.textContent,'Artist - Title');
  assert.equal(quiz.sealed,false);
  quiz.handle({type:'party.quiz.state',quizId:open.quizId,phase:'clear'});
  assert.equal(panel.hidden,true);
  assert.equal(elements.artist.value,'');
  quiz.handle({type:'party.quiz.state',...open,eligible:true,lockedFields:[]});
  quiz.handle({type:'party.quiz.state',quizId:open.quizId,phase:'closed'});
  quiz.handle({type:'party.quiz.state',quizId:'old-quiz',phase:'clear'});
  assert.equal(quiz.sealed,true);
  quiz.handle({type:'party.quiz.state',quizId:open.quizId,phase:'clear'});
  assert.equal(quiz.sealed,false);
  assert.deepEqual(phases,['sealed','sealed','unsealed','sealed','unsealed']);
});

test('first buzz wins one guess, timeout and submit cool down only the holder', () => {
  let now = 0;
  const quiz = new PartyQuiz(() => now);
  const buzz = {quizId:open.quizId, requestId:'b1', turn:0, playerId:'bob'};
  const guess = {...buzz, requestId:'g1', fields:{title:'a guess'}};
  assert(quiz.state({...open, turn:0}));
  assert(!quiz.guess('alice', guess));
  assert(!quiz.buzz('guest', buzz));
  assert.equal(quiz.buzz('alice', buzz).playerId, 'alice');
  assert(!quiz.buzz('bob', buzz));
  const paused = {...open, turn:1, answerPlayerId:'alice', remainingMs:20000};
  assert(!quiz.state({...paused, answerPlayerId:'bob'}));
  assert(quiz.state(paused));
  now = 5000;
  assert(quiz.state(paused));
  assert.equal(quiz.view('alice').remainingMs, 15000);
  assert(quiz.view('alice').answering);
  assert(!quiz.view('bob').answering);
  assert(!JSON.stringify(quiz.view('bob')).includes('alice'));
  assert(!quiz.guess('alice', guess));
  assert(!quiz.guess('bob', {...guess, turn:1}));
  assert(quiz.guess('alice', {...guess, turn:1}));
  assert(!quiz.guess('alice', {...guess, turn:1, requestId:'g2'}));
  assert(quiz.state({...open, turn:2}));
  assert(!quiz.state(paused));
  assert(!quiz.buzz('alice', {...buzz, turn:2}));
  assert(quiz.buzz('bob', {...buzz, turn:2}));
  assert(quiz.state({...paused, turn:3, answerPlayerId:'bob'}));
  now += 20000;
  assert(!quiz.guess('bob', {...guess, turn:3}));
  assert(quiz.state({...open, turn:4}));
  now += 6999;
  assert(!quiz.buzz('bob', {...buzz, turn:4}));
  assert.equal(quiz.view('bob').cooldownMs, 1);
  assert.equal(quiz.view('alice').cooldownMs, 0);
  now++;
  assert(quiz.buzz('bob', {...buzz, turn:4}));
});

test('phone switches from buzzer to a single guess and back to countdown', t => {
  const {quiz, button, form, elements, sent, setNow, status} = makePhone();
  t.after(() => quiz.reset());
  const state = {type:'party.quiz.state', ...open, eligible:true, turn:0, paused:false};
  quiz.handle(state);
  assert(elements.artist.closest().hidden);
  assert.equal(button.textContent, 'Buzz in');
  form.submit();
  form.submit();
  assert.deepEqual(sent, [{type:'party.quiz.buzz',quizId:open.quizId,requestId:'guess',turn:0}]);
  quiz.handle({...state, turn:1, paused:true, answering:true, remainingMs:20000});
  assert(!elements.artist.closest().hidden);
  elements.title.value = 'Answer';
  form.input();
  form.submit();
  form.submit();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].turn, 1);
  assert.deepEqual(sent[1].fields, {title:'Answer'});
  quiz.handle({...state, turn:2, cooldownMs:7000});
  assert.equal(elements.title.value, '');
  assert.match(status.textContent, /7 s/);
  assert(button.disabled);
  setNow(7000);
  form.input();
  assert(!button.disabled);
  quiz.handle({...state, turn:3, paused:true, answering:false});
  assert(button.disabled);
  assert(elements.title.closest().hidden);
  setNow(68000);
  form.input();
  assert.match(status.textContent, /resume/);
});
