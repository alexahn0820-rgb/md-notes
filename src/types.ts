/** 노트 한 개. path는 "폴더/제목.md" 형태의 순수 텍스트 파일 경로 */
export interface Note {
  path: string;
  content: string;
  updatedAt: number;
  /** 동기화된 적 있는 노트를 지우면 원격에도 반영할 수 있게 표시만 남긴다 */
  deleted?: boolean;
}

/** 마지막으로 동기화된 시점의 원격 sha와 내용 */
export interface SyncBase {
  path: string;
  sha: string;
  content: string;
}

/** 이미지 같은 첨부 파일 (attachments/…) */
export interface StoredFile {
  path: string;
  data: Blob;
  /** GitHub에 올라가 있으면 true */
  uploaded: boolean;
}

/** 휴지통에 든 노트 */
export interface TrashItem {
  path: string;
  content: string;
  deletedAt: number;
}

export interface GitHubSettings {
  token: string;
  owner: string;
  repo: string;
  /** 비우면 저장소 기본 브랜치 */
  branch: string;
}
