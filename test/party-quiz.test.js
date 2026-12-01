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

test('phone renders private locks, keeps the other field editable and clears the reveal', () => {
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
  now = 60000;
  form.submit();
  assert.equal(sent.length,1, 'the deadline wins even before the phone timer paints');
  quiz.reset();
  now = 1000;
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
