export function radioTracks(message, songSeq) {
  if (!message || (message.songSeq!=null && Number(message.songSeq)!==Number(songSeq)))return [];
  return Array.isArray(message.tracks)?message.tracks:message.text?[{text:String(message.text),notes:[]}]:[];
}
export function createRadioDisplay({document,state,position,progress,renderLyrics,control,music,wake}) {
  const root=document.getElementById('radioPanel'),lyrics=document.getElementById('radioLyrics');
  const status=document.getElementById('radioStatus'),title=document.getElementById('radioTitle');
  const bar=document.getElementById('radioProgress'),scores=document.getElementById('radioScores');
  const musicButton = document.getElementById('radioMusic');
  const wakeButton = document.getElementById('radioWake');
  const playback = document.getElementById('radioPlayback');
  const setText = (element, text) => {
    if (element.textContent !== text) element.textContent = text;
  };
  musicButton.addEventListener('click', music);
  const previous = document.getElementById('radioPrevious'), next = document.getElementById('radioNext');
  const pause = document.getElementById('radioPause');
  const pauseCommand = () => state().gameState === 'paused' ? 'game.resume' : 'game.pause';
  previous.addEventListener('click',()=>control('continuous.previous'));
  next.addEventListener('click',()=>control('continuous.skip'));
  pause.addEventListener('click',()=>control(pauseCommand()));
  wakeButton.addEventListener('click', wake);
  document.getElementById('radioFullscreen').addEventListener('click',async()=>{
    try {if(document.fullscreenElement)await document.exitFullscreen();else await root.requestFullscreen();}
    catch {status.textContent='Fullscreen is unavailable in this browser.';}
  });
  let recovering=false;
  return {render() {
    const current=state(),tracks=radioTracks(current.currentLyricsMessage,current.songSeq);
    const enabled = current.settings?.playMusicOnDevice;
    const audio = current.deviceMusicAudio;
    setText(musicButton, !enabled ? 'Enable music' : current.deviceMusicBlocked ? 'Start music' : 'Disable music');
    const musicState = !enabled ? 'Music off' : current.deviceMusicStickyErrorText ||
      (current.deviceMusicBlocked ? 'Tap Start music to allow playback' :
       current.gameState === 'paused' ? 'Music paused' :
       !['singing','song_select'].includes(current.gameState) ? 'Music on, waiting for a song' :
       !audio || audio.paused ? 'Music on, waiting for playback' :
       audio.readyState < 3 ? 'Buffering music' : 'Music playing');
    wakeButton.disabled = Boolean(current.wakeLockUnsupported);
    setText(wakeButton, current.wakeLockHandle || current.settings?.wakeLock && !wakeButton.disabled
      ? 'Turn off keep awake' : 'Keep screen awake');
    const screenState = wakeButton.disabled ? 'Keep awake unavailable' :
      current.wakeLockHandle ? 'Screen kept awake' : current.wakeLockPending ? 'Requesting screen lock' :
      current.settings?.wakeLock ? 'Browser did not keep screen awake' : 'Screen can sleep';
    setText(playback, `${musicState} · ${screenState}`);
    title.textContent=[current.currentSongMessage?.artist,current.currentSongMessage?.title].filter(Boolean).join(' - ')||'Waiting for a song';
    while(lyrics.children.length>tracks.length)lyrics.lastElementChild.remove();
    while(lyrics.children.length<tracks.length)lyrics.append(document.createElement('p'));
    tracks.forEach((track,index)=>renderLyrics(lyrics.children[index],track,position()));
    bar.value=progress();
    const showScores=document.getElementById('radioShowScores').checked;
    const players = current.scoreSnapshot?.players || [];
    setText(scores, showScores ? players.map(p => `${p.name || `Player ${p.slot}`}: ${p.scoreTotal ?? p.score ?? 0}`).join(' / ') || 'No player scores yet' : '');
    const capabilities = current.songSelect?.apiCapabilities;
    const canControl = current.role === 'controller' && !current.hostRecovering;
    const hasCommand = command => !Array.isArray(capabilities) || capabilities.includes(command);
    previous.hidden = !canControl || !current.continuousActive || !hasCommand('continuous.previous');
    next.hidden = !canControl || !current.continuousActive || !hasCommand('continuous.skip');
    pause.hidden = !canControl || !['singing','paused'].includes(current.gameState) || !hasCommand(pauseCommand());
    pause.textContent = current.gameState === 'paused' ? 'Resume' : 'Pause';
    if(current.hostRecovering)status.textContent=current.relayRecovering
      ? 'Connection lost. Reconnecting...' : 'Game disconnected. Reconnecting...';
    else if(recovering)status.textContent='';
    recovering=Boolean(current.hostRecovering);
  }};
}
