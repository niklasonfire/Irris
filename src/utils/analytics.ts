import { Channel, invoke } from '@tauri-apps/api/core';
import { Invokes } from '@rapidraw/types/invokes';
import type { ChannelConfig, WaveformData } from '@rapidraw/types/editor';
import { useEditorStore } from '@rapidraw/store/useEditorStore';

const parseAnalyticsPacket = async (buffer: ArrayBuffer) => {
  const view = new DataView(buffer);
  let offset = 0;
  const readU32 = () => {
    const value = view.getUint32(offset, true);
    offset += 4;
    return value;
  };

  const pathLength = readU32();
  const path = new TextDecoder().decode(new Uint8Array(buffer, offset, pathLength));
  offset += pathLength;
  const sdrWhite = view.getFloat32(offset, true);
  offset += 4;

  const bins = readU32();
  let histogram: ChannelConfig | null = null;
  if (bins > 0) {
    const readChannel = () => {
      const channel = new Array<number>(bins);
      for (let i = 0; i < bins; i++) {
        channel[i] = view.getFloat32(offset, true);
        offset += 4;
      }
      return channel;
    };
    histogram = { red: readChannel(), green: readChannel(), blue: readChannel(), luma: readChannel() };
  }

  const width = readU32();
  const height = readU32();
  let waveform: WaveformData | null = null;
  if (width > 0 && height > 0) {
    const readPlane = () => {
      const length = readU32();
      const plane = new Uint8ClampedArray(buffer, offset, length);
      offset += length;
      return length === width * height * 4 ? createImageBitmap(new ImageData(plane, width, height)) : null;
    };
    const [rgb, luma, parade, vectorscope] = await Promise.all([readPlane(), readPlane(), readPlane(), readPlane()]);
    waveform = { width, height, rgb, luma, parade, vectorscope };
  }

  return { path, sdrWhite, histogram, waveform };
};

export function subscribeAnalytics(accepts: (path: string) => boolean) {
  let analyticsSequence = 0;
  let latestAppliedAnalytics = 0;
  const analyticsChannel = new Channel<ArrayBuffer>();
  analyticsChannel.onmessage = async (buffer) => {
    const sequence = ++analyticsSequence;
    const { path, sdrWhite, histogram, waveform } = await parseAnalyticsPacket(buffer);
    if (sequence < latestAppliedAnalytics || !accepts(path)) return;
    latestAppliedAnalytics = sequence;
    const update: { histogram?: ChannelConfig; waveform?: WaveformData; scopeWhite: number } = { scopeWhite: sdrWhite };
    if (histogram) update.histogram = histogram;
    if (waveform) update.waveform = waveform;
    useEditorStore.getState().setEditor(update);
  };
  return invoke(Invokes.SubscribeAnalytics, { channel: analyticsChannel });
}
