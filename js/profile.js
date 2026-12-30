// What this TV can play, in the words Emby's PlaybackInfo understands.
//
// Three delivery levels, cheapest for the server first. The player starts at
// the lowest one that can work and moves up only when the TV fails:
export const ORIGINAL = 0; // Emby sends the file as it is.
export const REPACKAGE = 1; // Picture copied into HLS, sound converted if needed.
export const CONVERT = 2; // Picture re-encoded to H.264. Heavy on a shared server.

const MAX_BITRATE = 120000000;
const TEXT_SUBTITLES = ['srt', 'subrip', 'ass', 'ssa', 'vtt', 'webvtt', 'mov_text', 'ttml', 'smi', 'text'];
const IMAGE_SUBTITLES = ['pgssub', 'pgs', 'dvdsub', 'dvbsub', 'vobsub', 'sub'];

export const isTextSubtitle = (stream) =>
  stream.IsTextSubtitleStream != null ? !!stream.IsTextSubtitleStream : TEXT_SUBTITLES.includes(String(stream.Codec).toLowerCase());

/** Model, VIDAA version and engine out of the user agent; vidaa is null elsewhere. */
export function parseAgent(ua) {
  const vidaa = /VIDAA\/([\d.]+)\s*\(([^)]*)\)/.exec(ua);
  const chrome = /Chrome\/(\d+)/.exec(ua);
  const fields = vidaa ? vidaa[2].split(';') : [];
  return {
    vidaa: vidaa ? vidaa[1] : null,
    // The browser app on older sets: "(TV; rv:66.0) … TvBrowser/5.0".
    tvBrowser: /\bTvBrowser\//.test(ua),
    model: fields[2] || null,
    firmware: fields[3] || null,
    chrome: chrome ? Number(chrome[1]) : 0,
  };
}

/**
 * @param agent from parseAgent
 * @param can   (mimeWithCodecs) => boolean: canPlayType
 * @param mse   (mimeWithCodecs) => boolean: MediaSource.isTypeSupported
 */
export function detect(agent, can, mse) {
  const tv = !!agent.vidaa;
  const either = (type) => can(type) || mse(type);
  const hevcType = 'video/mp4; codecs="hvc1.2.4.L153.B0"';
  return {
    tv,
    hevc: either(hevcType),
    mseHevc: mse(hevcType),
    dolbyVision: either('video/mp4; codecs="dvh1.08.06"'),
    av1: either('video/mp4; codecs="av01.0.08M.10"'),
    ac3: either('audio/mp4; codecs="ac-3"') || tv,
    eac3: either('audio/mp4; codecs="ec-3"') || tv,
    mseAc3: mse('audio/mp4; codecs="ac-3"'),
    // Reports disagree about MKV on VIDAA. Trying costs the server nothing: the
    // player repackages when the TV refuses the file.
    mkv: tv || either('video/x-matroska; codecs="avc1.640028"'),
    // Measured on a Hisense A7 (2026-12-29): its browser denies MKV but plays
    // H.264 in it. 4K HEVC in MKV gave no picture, so that is repackaged.
    mkvH264: !!agent.tvBrowser,
  };
}

const list = (...parts) => parts.filter(Boolean).join(',');

export function deviceProfile(caps, level) {
  const video = level === CONVERT ? 'h264' : list('h264', caps.hevc && 'hevc', caps.av1 && 'av1');
  const hlsVideo = level === CONVERT ? 'h264' : list('h264', caps.mseHevc && 'hevc');
  // DTS and TrueHD vary by set, so the server converts the sound only.
  const sound = list('aac', 'mp3', 'flac', 'opus', caps.ac3 && 'ac3', caps.eac3 && 'eac3');
  const files = [{ Type: 'Video', Container: list('mp4', 'm4v', 'mov', caps.mkv && 'mkv,matroska'), VideoCodec: video, AudioCodec: sound }];
  if (caps.mkvH264 && !caps.mkv) files.push({ Type: 'Video', Container: 'mkv,matroska', VideoCodec: 'h264', AudioCodec: sound });
  return {
    Name: 'Silo VIDAA',
    MaxStreamingBitrate: MAX_BITRATE,
    MaxStaticBitrate: MAX_BITRATE,
    DirectPlayProfiles: files,
    TranscodingProfiles: [{
      Type: 'Video', Container: 'ts', Protocol: 'hls', Context: 'Streaming',
      VideoCodec: hlsVideo,
      // No E-AC3: hls.js stops with "Unsupported EC-3 in M2TS". Emby converts that sound.
      AudioCodec: level === CONVERT ? 'aac' : list('aac', 'mp3', caps.mseAc3 && 'ac3'),
      MaxAudioChannels: '6', BreakOnNonKeyFrames: true,
    }],
    CodecProfiles: level === CONVERT
      ? [{ Type: 'Video', Codec: 'h264', Conditions: [
        { Condition: 'LessThanEqual', Property: 'Height', Value: '1080', IsRequired: true },
        { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
      ] }]
      : [],
    SubtitleProfiles: TEXT_SUBTITLES.map((Format) => ({ Format, Method: 'External' }))
      .concat(IMAGE_SUBTITLES.map((Format) => ({ Format, Method: 'Encode' }))),
  };
}

/** The PlaybackInfo body. Subtitles drawn by the app are not mentioned to Emby. */
export function playbackRequest({ userId, sourceId, audioIndex, burnSubtitle, streamSubtitle, level, caps }) {
  const profile = deviceProfile(caps, level);
  if (streamSubtitle != null) {
    // Text sent in small pieces beside the video, for films too big to be searched in one request.
    profile.TranscodingProfiles[0].ManifestSubtitles = 'vtt';
    profile.SubtitleProfiles = [{ Format: 'vtt', Method: 'Hls' }].concat(profile.SubtitleProfiles.filter((s) => s.Method === 'Encode'));
  }
  const body = {
    UserId: userId,
    MediaSourceId: sourceId,
    SubtitleStreamIndex: burnSubtitle != null ? burnSubtitle : streamSubtitle != null ? streamSubtitle : -1,
    // 1080p at 10 Mbps is the same step Android TV's quality menu offers.
    MaxStreamingBitrate: level === CONVERT ? 10000000 : MAX_BITRATE,
    EnableDirectPlay: level === ORIGINAL,
    EnableDirectStream: level === ORIGINAL,
    EnableTranscoding: true,
    AllowVideoStreamCopy: level !== CONVERT,
    AllowAudioStreamCopy: true,
    AutoOpenLiveStream: false,
    DeviceProfile: profile,
  };
  if (audioIndex != null) body.AudioStreamIndex = audioIndex;
  return body;
}

/** The lowest level that can honour the chosen tracks. */
export function startLevel({ defaultAudio, audioIndex, burnSubtitle }) {
  if (burnSubtitle != null) return CONVERT;
  // The browser only plays a file's default sound track.
  return audioIndex != null && audioIndex !== defaultAudio ? REPACKAGE : ORIGINAL;
}

/** Reads Emby's answer: which address to open and what to report. */
export function chooseStream(source, level, videoCodecs) {
  if (level === ORIGINAL && source.SupportsDirectPlay) return { kind: 'file', method: 'DirectPlay', level: ORIGINAL };
  if (!source.TranscodingUrl) return null;
  const video = (source.MediaStreams || []).find((s) => s.Type === 'Video');
  const copied = level !== CONVERT && video && videoCodecs.split(',').includes(String(video.Codec).toLowerCase());
  return { kind: 'hls', url: source.TranscodingUrl, method: copied ? 'DirectStream' : 'Transcode', level: copied ? REPACKAGE : CONVERT };
}
