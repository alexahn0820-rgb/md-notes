import { useRef, useState } from 'react';
import type { GitHubSettings } from '../types';
import { GitHubRemote } from '../sync/GitHubRemote';
import { Icon } from './Icon';
import { ASK_MODELS, type AskConfig } from './AskView';

interface Props {
  settings: GitHubSettings | null;
  noteCount: number;
  onSave: (s: GitHubSettings | null) => Promise<void>;
  onExport: () => void | Promise<void>;
  /** 결과 메시지를 돌려준다 */
  onImport: (file: File) => Promise<string>;
  /** AI 카드 상태 (kb/notes.jsonl) */
  kbInfo?: string | null;
  /** 앱 안 AI 질문 설정 */
  ask: AskConfig | null;
  onSaveAsk: (c: AskConfig | null) => Promise<void>;
  onBack: () => void;
}

const EMPTY: GitHubSettings = { token: '', owner: '', repo: '', branch: '' };

export function Settings({ settings, noteCount, onSave, onExport, onImport, kbInfo, ask, onSaveAsk, onBack }: Props) {
  const [askKey, setAskKey] = useState(ask?.key ?? '');
  const [askModel, setAskModel] = useState(ask?.model ?? ASK_MODELS[0].id);
  const [askMsg, setAskMsg] = useState<string | null>(null);
  const [form, setForm] = useState<GitHubSettings>(settings ?? EMPTY);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function importFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // 같은 파일을 다시 골라도 동작하게
    if (!file) return;
    setImporting(true);
    setImportMsg(null);
    try {
      setImportMsg({ ok: true, text: await onImport(file) });
    } catch (err) {
      setImportMsg({ ok: false, text: `불러오지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setImporting(false);
    }
  }

  const set = (k: keyof GitHubSettings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const filled = form.token.trim() && form.owner.trim() && form.repo.trim();

  async function test() {
    setBusy(true);
    setMsg(null);
    try {
      const files = await new GitHubRemote(form).list();
      setMsg({ ok: true, text: `연결 성공: 저장소에 .md 파일 ${files.size}개` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      await onSave(filled ? { ...form, owner: form.owner.trim(), repo: form.repo.trim(), branch: form.branch.trim() } : null);
      setMsg({ ok: true, text: filled ? '저장했습니다. 동기화를 시작합니다.' : '동기화를 껐습니다.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel settings">
      <header className="bar">
        <button className="icon-btn" onClick={onBack} aria-label="뒤로">
          <Icon name="back" size={26} />
        </button>
        <h1 className="bar-title">설정</h1>
      </header>
      <div className="settings-body">
        <section>
          <h2>GitHub 동기화</h2>
          <p className="muted small">
            노트를 비공개 GitHub 저장소에 <code>.md</code> 파일로 저장합니다. 토큰은 이 기기 안에만 저장됩니다.
          </p>
          <label>
            소유자 (사용자 이름)
            <input value={form.owner} onChange={set('owner')} placeholder="my-github-id" autoCapitalize="off" autoCorrect="off" />
          </label>
          <label>
            저장소 이름
            <input value={form.repo} onChange={set('repo')} placeholder="my-notes" autoCapitalize="off" autoCorrect="off" />
          </label>
          <label>
            브랜치 <span className="muted small">(비우면 기본 브랜치)</span>
            <input value={form.branch} onChange={set('branch')} placeholder="main" autoCapitalize="off" autoCorrect="off" />
          </label>
          <label>
            개인 액세스 토큰
            <input
              type="password"
              value={form.token}
              onChange={set('token')}
              placeholder="github_pat_…"
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
            />
          </label>
          <div className="row">
            <button className="btn" onClick={test} disabled={!filled || busy}>
              연결 테스트
            </button>
            <button className="btn primary" onClick={save} disabled={busy}>
              저장
            </button>
          </div>
          {msg && <p className={msg.ok ? 'ok' : 'err'}>{msg.text}</p>}
          <details className="help">
            <summary>토큰 만드는 방법</summary>
            <ol>
              <li>GitHub에서 노트용 비공개 저장소를 만듭니다 (비어 있어도 됩니다).</li>
              <li>
                GitHub → Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b> → Generate new
                token
              </li>
              <li>Repository access: <b>Only select repositories</b> → 노트 저장소 하나만 선택</li>
              <li>Permissions → Repository permissions → <b>Contents: Read and write</b></li>
              <li>만료일을 정하고 생성한 토큰을 위에 붙여 넣습니다.</li>
            </ol>
          </details>
          {settings && (
            <button className="btn link danger" onClick={() => { setForm(EMPTY); }}>
              입력값 지우기 (저장을 눌러야 적용)
            </button>
          )}
        </section>
        <section>
          <h2>백업</h2>
          <p className="muted small">
            노트 {noteCount}개와 이미지, 휴지통, 저장한 검색을 zip 파일 하나로 내려받습니다. GitHub 토큰은 넣지 않습니다.
            불러오기는 이 백업이나 다른 앱의 zip에서 <code>.md</code> 파일과 이미지를 가져옵니다.
            이름이 같은 노트가 있으면 덮어쓰지 않고 "(가져옴)"을 붙여 따로 저장합니다.
          </p>
          <div className="row">
            <button className="btn" onClick={() => void onExport()} disabled={!noteCount}>
              전체 백업 내려받기
            </button>
            <button className="btn" onClick={() => fileRef.current?.click()} disabled={importing}>
              {importing ? '불러오는 중…' : 'zip 불러오기'}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(e) => void importFile(e)}
          />
          {importMsg && <p className={importMsg.ok ? 'ok' : 'err'}>{importMsg.text}</p>}
        </section>
        <section>
          <h2>AI 정리 데이터</h2>
          <p className="muted small">
            노트 저장소의 <code>kb/notes.jsonl</code>(AI가 만든 노트 카드)을 동기화 때 받아 목록 요약과 태그에 씁니다.
            앱은 읽기만 합니다.
          </p>
          <p className="small">{kbInfo ?? '아직 없음'}</p>
        </section>
        <section>
          <h2>AI에게 묻기</h2>
          <p className="muted small">
            목록의 "AI에게 묻기"에서 노트를 근거로 Claude에게 질문합니다. 본인의 Anthropic API 키가 필요하고, 사용료는 그 Console 계정에
            청구됩니다. 키는 이 기기에만 저장되며 동기화·백업에 들어가지 않고, Anthropic API로만 직접 보냅니다.
            키는 <code>platform.claude.com</code>의 API Keys에서 만들 수 있습니다. 이 앱 전용 키를 만들고 Console에서 월 사용 한도를 정해 두세요.
          </p>
          <label>
            API 키
            <input
              type="password"
              autoComplete="off"
              value={askKey}
              onChange={(e) => setAskKey(e.target.value)}
              placeholder="sk-ant-…"
            />
          </label>
          <label>
            모델
            <select value={askModel} onChange={(e) => setAskModel(e.target.value)}>
              {ASK_MODELS.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
          <div className="row">
            <button
              className="btn primary"
              disabled={!askKey.trim()}
              onClick={async () => {
                await onSaveAsk({ key: askKey.trim(), model: askModel });
                setAskMsg('저장했습니다.');
              }}
            >
              저장
            </button>
            {ask && (
              <button
                className="btn danger"
                onClick={async () => {
                  await onSaveAsk(null);
                  setAskKey('');
                  setAskMsg('키를 지웠습니다.');
                }}
              >
                키 지우기
              </button>
            )}
          </div>
          {askMsg && <p className="ok">{askMsg}</p>}
        </section>
        <section>
          <h2>도움말</h2>
          <details className="help" open>
            <summary>검색 조건</summary>
            <ul className="small">
              <li><code>회의 단가</code> 두 말이 모두 있는 노트 · <code>"단가 인하"</code> 정확한 문구 · <code>-보류</code> 제외</li>
              <li><code>#계약</code> 태그 · <code>type:회의록</code> <code>project:A</code> <code>status:진행</code> <code>people:김철수</code></li>
              <li><code>path:inbox</code> 폴더 · <code>is:pinned</code> 고정 · <code>is:orphan</code> 연결 없음 · <code>has:task</code> 할 일 · <code>has:due</code> 기한</li>
              <li><code>after:2026-12-01</code> <code>before:2026-12-31</code> 작성일 · <code>ㅎㅇㄹ</code> 초성으로 제목 찾기</li>
            </ul>
          </details>
          <details className="help">
            <summary>단축키 (PC)</summary>
            <ul className="small">
              <li><code>Ctrl+K</code> 또는 <code>Ctrl+O</code> 빠른 열기</li>
              <li><code>Alt+N</code> 새 노트 · <code>Alt+M</code> 빠른 메모 · <code>Alt+D</code> 오늘 데일리 노트</li>
            </ul>
          </details>
          <details className="help">
            <summary>노트 쓰기</summary>
            <ul className="small">
              <li><code>[[노트]]</code> 링크 · <code>[[노트#제목]]</code> 제목으로 이동 · <code>![[노트]]</code> 노트 끼워 넣기</li>
              <li><code>- [ ] 할 일 📅 2026-12-29</code> 기한 있는 할 일 · 보기 화면에서 체크 가능</li>
              <li><code>&gt; [!note] 제목</code> 콜아웃 상자 (note, tip, warning, danger, question …)</li>
              <li>이미지는 붙여넣거나 도구줄의 "이미지"로 넣으면 <code>attachments/</code>에 저장·동기화됩니다.</li>
              <li>목록 위의 "폴더"를 누르면 폴더 트리로 봅니다. PC에서는 노트나 폴더를 다른 폴더로 끌어다 놓고, 휴대폰에서는 옆의 ⋯ 메뉴로 옮깁니다.</li>
              <li><code>private/</code> 폴더의 노트는 AI 정리와 "AI에게 묻기"에서 빠집니다.</li>
              <li><code>templates/</code> 폴더의 노트는 템플릿이 됩니다. "데일리"라는 이름이면 데일리 노트에 쓰입니다.</li>
            </ul>
          </details>
        </section>
        <section>
          <h2>휴대폰에 설치</h2>
          <p className="muted small">
            아이폰: Safari에서 공유 버튼 → <b>홈 화면에 추가</b>
            <br />
            안드로이드: Chrome 메뉴(⋮) → <b>홈 화면에 추가</b> 또는 <b>앱 설치</b>
          </p>
        </section>
      </div>
    </div>
  );
}
