export interface SyncReport {
  uploaded: string[];
  downloaded: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  /** 양쪽 수정을 자동으로 합친 노트 */
  merged: string[];
  /** 만들어진 충돌 사본 경로 */
  conflicts: string[];
  /** 파일별 실패 (다음 동기화 때 다시 시도) */
  errors: { path: string; message: string }[];
  /** 올리는 사이에 다른 기기가 먼저 올려서 이번 업로드를 취소함 (곧바로 다시 동기화하면 된다) */
  stale?: boolean;
}

/** 동기화 인터페이스. 출시 버전에서 정식 로그인/동기화 방식으로 교체한다 */
export interface SyncAdapter {
  sync(): Promise<SyncReport>;
}

/** 한 번에 올릴 변경 하나 */
export interface RemoteChange {
  path: string;
  /** 노트 내용 */
  content?: string;
  /** 첨부 파일 바이트 */
  bytes?: Uint8Array;
  /** 삭제 */
  delete?: boolean;
}

/** 원격 저장소에 대한 최소한의 파일 연산 */
export interface RemoteRepo {
  /** 경로 → sha */
  list(): Promise<Map<string, string>>;
  read(path: string, sha: string): Promise<string>;
  /** 새 sha를 돌려준다. prevSha가 없으면 새 파일 생성 */
  write(path: string, content: string, prevSha?: string): Promise<string>;
  remove(path: string, sha: string): Promise<void>;
  /**
   * 여러 변경을 커밋 하나로 올린다 (있으면 write/remove 대신 쓴다).
   * list() 이후 원격이 바뀌었으면 아무것도 올리지 않고 StaleError를 던진다.
   * 돌려주는 값: 올린 파일 경로 → 새 sha
   */
  commit?(changes: RemoteChange[], message: string): Promise<Map<string, string>>;
}

export class StaleError extends Error {
  constructor() {
    super('다른 기기가 먼저 올려서 다시 동기화합니다');
  }
}
