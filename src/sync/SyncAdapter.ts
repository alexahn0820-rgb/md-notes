export interface SyncReport {
  uploaded: string[];
  downloaded: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  /** 만들어진 충돌 사본 경로 */
  conflicts: string[];
  /** 파일별 실패 (다음 동기화 때 다시 시도) */
  errors: { path: string; message: string }[];
}

/** 동기화 인터페이스. 출시 버전에서 정식 로그인/동기화 방식으로 교체한다 */
export interface SyncAdapter {
  sync(): Promise<SyncReport>;
}

/** 원격 저장소에 대한 최소한의 파일 연산 */
export interface RemoteRepo {
  /** 경로 → sha */
  list(): Promise<Map<string, string>>;
  read(path: string, sha: string): Promise<string>;
  /** 새 sha를 돌려준다. prevSha가 없으면 새 파일 생성 */
  write(path: string, content: string, prevSha?: string): Promise<string>;
  remove(path: string, sha: string): Promise<void>;
}
