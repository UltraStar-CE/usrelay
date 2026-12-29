// SPDX-License-Identifier: GPL-2.0-or-later
import {PitchStream} from './pitch-stream.js?v=pitch-recovery';

// Keep CAMDF off both the UI thread and the real-time audio render thread.
let stream;
self.onmessage = ({data}) => {
  if (data.type === 'start') {
    stream = new PitchStream(result => self.postMessage(result));
    return;
  }
  if (data.type === 'audio.pitch.window') return stream.schedule(data);
  if (data.type === 'reset') return stream.plans.clear();
  const result = data.type === 'audio.pitch.result' ? stream.compare(data) : stream.push(data);
  if (result) self.postMessage(result);
};
