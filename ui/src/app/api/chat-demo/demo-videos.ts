/**
 * Demo video search — development only.
 *
 * Shared by /api/chat-demo (the `play` SSE event) and /api/ai/play-video (the
 * retry button), so both paths return the same shape and the same videos. The
 * ids are real public YouTube videos, so the embed itself works offline from
 * any real backend.
 *
 * A query mentioning "broken", "missing" or "nothing" returns the failure
 * shape, so the card's failure state can be tried on purpose.
 */

export interface DemoVideoResult {
  ok: boolean;
  query: string;
  video: Record<string, unknown> | null;
  candidates: Array<Record<string, unknown>>;
  message?: string;
}

const DEMO_VIDEOS = [
  {
    videoId: 'jNQXAC9IVRw',
    title: 'Me at the zoo — the first video on YouTube',
    channel: 'jawed',
    duration: '0:19',
  },
  {
    videoId: 'aqz-KE-bpKQ',
    title: 'Big Buck Bunny — Blender open movie',
    channel: 'Blender',
    duration: '10:34',
  },
  {
    videoId: 'YE7VzlLtp-4',
    title: 'Big Buck Bunny — short clip',
    channel: 'Blender Foundation',
    duration: '0:33',
  },
  {
    videoId: 'M7lc1UVf-VE',
    title: 'YouTube Player API — sample video',
    channel: 'Google Developers',
    duration: '1:00',
  },
  {
    videoId: 'dQw4w9WgXcQ',
    title: 'A classic music video',
    channel: 'YouTube',
    duration: '3:33',
  },
];

export function demoVideoSearch(query: string): DemoVideoResult {
  if (/broken|missing|nothing|fail/i.test(query)) {
    return {
      ok: false,
      query,
      video: null,
      candidates: [],
      message: 'No video could be found for that search.',
    };
  }

  const candidates = DEMO_VIDEOS.map(video => ({
    ...video,
    watchUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
    thumbnailUrl: `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
  }));

  return {ok: true, query, video: candidates[0], candidates};
}
