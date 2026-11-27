import { Midi } from '@tonejs/midi'
import { newStudioTrack, parseStudioDraft, studioPitches, type StudioDraft } from './soundStudio'

export function midiToDraft(bytes: ArrayBuffer, previous: StudioDraft): StudioDraft {
  const midi = new Midi(bytes)
  const bpm = Math.max(40, Math.min(240, Math.round(midi.header.tempos[0]?.bpm ?? previous.music.bpm)))
  const stepLength = 60 / bpm / 4
  const lastStep = Math.max(0, ...midi.tracks.flatMap(track => track.notes.map(note => Math.round(note.time / stepLength))))
  const bars = Math.min(16, Math.max(1, Math.ceil((lastStep + 1) / 16)))
  const tracks = midi.tracks.filter(track => track.channel !== 9 && track.notes.length).slice(0, 8).map((track, index) => {
    const result = newStudioTrack(index)
    result.name = track.name.slice(0, 48) || result.name
    for (const note of track.notes) {
      const step = Math.round(note.time / stepLength), row = studioPitches.indexOf(note.name as typeof studioPitches[number])
      if (row >= 0 && step >= 0 && step < bars * 16 && !result.notes[row].includes(step)) result.notes[row].push(step)
    }
    return result
  })
  const drums = Array(bars * 16).fill(false) as boolean[]
  for (const track of midi.tracks.filter(track => track.channel === 9)) for (const note of track.notes) {
    const step = Math.round(note.time / stepLength)
    if (step >= 0 && step < drums.length) drums[step] = true
  }
  return parseStudioDraft(JSON.stringify({ ...previous, mode: 'music', music: { bpm, bars, tracks: tracks.length ? tracks : [newStudioTrack(0)], drums } }))
}

export function draftToMidi(draft: StudioDraft): Uint8Array {
  const valid = parseStudioDraft(JSON.stringify(draft))
  const midi = new Midi()
  midi.header.setTempo(valid.music.bpm)
  const stepLength = 60 / valid.music.bpm / 4
  for (const source of valid.music.tracks) {
    const track = midi.addTrack(); track.name = source.name
    for (let row = 0; row < studioPitches.length; row++) for (const step of source.notes[row]) track.addNote({ name: studioPitches[row], time: step * stepLength, duration: stepLength * 1.5, velocity: source.gain })
  }
  const drum = midi.addTrack(); drum.name = 'Drums'; drum.channel = 9
  valid.music.drums.forEach((active, step) => { if (active) drum.addNote({ midi: 36, time: step * stepLength, duration: stepLength, velocity: .8 }) })
  return midi.toArray()
}
