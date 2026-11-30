import { ProcessingError } from './errors.js';

export type VideoId = string & { readonly __brand: 'VideoId' };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const PATH_WITH_ID = /^\/(?:shorts|live|embed)\/([^/]+)\/?$/;

export function parseVideoLink(link: string): VideoId {
  const url = URL.parse(link.trim());
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw invalid('YouTube 영상 링크가 아닙니다. https:// 로 시작하는 링크를 넣어 주세요.');
  }
  if (url.hostname === 'music.youtube.com') {
    throw invalid('YouTube Music 링크는 처리하지 않습니다.');
  }

  let id: string | null | undefined;
  if (url.hostname === 'youtu.be') {
    id = url.pathname.slice(1).replace(/\/$/, '');
  } else if (YOUTUBE_HOSTS.has(url.hostname)) {
    id = url.pathname === '/watch' ? url.searchParams.get('v') : PATH_WITH_ID.exec(url.pathname)?.[1];
    if (!id && url.searchParams.has('list')) {
      throw invalid('재생목록 링크는 처리하지 않습니다. 영상 하나의 링크를 넣어 주세요.');
    }
  } else {
    throw invalid('YouTube 영상 링크가 아닙니다.');
  }

  if (!id || !VIDEO_ID.test(id)) {
    throw invalid('링크에서 영상 ID를 찾을 수 없습니다.');
  }
  return id as VideoId;
}

export function videoUrl(id: VideoId): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

function invalid(message: string): ProcessingError {
  return new ProcessingError('invalid-input', message);
}
