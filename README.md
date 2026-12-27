# MD 노트

휴대폰과 PC 브라우저에서 같은 앱으로 쓰는 마크다운 노트 PWA입니다. 노트는 기기에 저장되고, GitHub 비공개 저장소에 `.md` 파일로 동기화됩니다. 별도 서버는 없습니다.

처음 쓰는 방법은 [사용 설명서](docs/사용-설명서.html)에 있습니다. 내려받아 브라우저로 여세요.

## 기능

| 분야 | 내용 |
| --- | --- |
| 노트 | 생성·수정·삭제(휴지통 30일), 제목 변경 시 폴더 이동과 다른 노트의 `[[링크]]` 자동 수정, 0.5초 자동 저장, 새 노트에 `id`·`created` 기록 |
| 폴더 | 목록/폴더 트리 전환, 폴더 만들기·이름 변경·삭제(휴지통), 노트와 폴더를 끌어다 놓거나 메뉴로 이동. 옮겨도 `[[링크]]` 유지, 이동 직후 10초 동안 되돌리기, `private/` 밖으로 옮길 때 확인. 빈 폴더는 노트를 넣기 전까지 그 기기에만 보임 |
| 편집 | CodeMirror 6, 보기 전환, 실시간 미리보기(켜고 끄기), 휴대폰 키보드 위 도구줄, 표 편집 도우미, 이미지 붙여넣기·끌어다 놓기, 선택 부분을 새 노트로 빼기 |
| 보기 | 체크박스 눌러 반영, 콜아웃(`> [!tip]`), `![[노트]]` 끼워 넣기, `[[노트#제목]]` 이동, 수식(KaTeX), 다이어그램(Mermaid) |
| 정리 | 템플릿(`templates/`), 데일리 노트, 빠른 메모와 인박스 정리, 속성 편집기(종류·상태·프로젝트·기한·사람·별칭·태그), 태그 관리, 할 일 모아 보기 |
| 찾기 | 조건 검색(`type:` `project:` `people:` `"문구"` `-제외` `#태그` `is:` `has:` `after:` `before:`), 초성 검색, 검색 저장, 빠른 열기(`Ctrl+K`), 링크 안 된 언급, 관련 노트 추천, 링크 그래프 |
| AI | 노트 저장소의 AI 정리 데이터(`kb/notes.jsonl` 카드, `kb/graph.json` 그래프, `wiki/` 위키) 표시, 앱 안에서 AI에게 묻기(본인 Anthropic API 키) |
| 인박스 제안 | 버튼을 누르면 노트 저장소의 GitHub Actions에서 Claude Code가 메모마다 제목·폴더·태그·연결을 제안(`kb/inbox.json`). 승인한 것만 적용, 되돌리기 가능. API 키 불필요 |
| 동기화 | GitHub REST API 3-way 동기화. 서로 다른 줄은 자동 병합, 같은 줄은 충돌 사본. 한 번에 커밋 하나. 편집 5초 뒤, 앱 복귀·내릴 때, 켜 둔 동안 3분마다 |
| 오프라인 | 서비스 워커. 수식·다이어그램·AI 질문용 파일은 처음 쓸 때 받아 저장 |
| 백업 | 전체 백업 zip(노트·이미지·휴지통·저장한 검색, 토큰 제외), zip 불러오기(덮어쓰지 않음) |

## 개발

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 동기화·병합·링크·검색·표·백업 등 자동 테스트
npm run build    # dist/ 에 정적 파일 생성
```

홈 화면 설치와 오프라인 기능은 **HTTPS**에서만 동작합니다.

## 배포

`main`에 push하면 `.github/workflows/deploy.yml`이 GitHub Pages에 배포합니다. 코드에는 토큰 같은 비밀 정보가 없습니다.

## 동기화 설정

1. 노트용 **비공개** 저장소를 만듭니다.
2. GitHub → Settings → Developer settings → Fine-grained tokens → 노트 저장소 하나만, **Contents: Read and write**, 만료일 설정.
3. 앱 → 설정에 소유자/저장소/토큰 입력 → 연결 테스트 → 저장. 기기마다 같은 값을 넣습니다.

토큰과 Anthropic API 키는 그 기기의 IndexedDB에만 저장되고 동기화·백업·로그에 들어가지 않습니다.

## AI 정리 데이터 (노트 저장소 쪽)

노트 저장소의 `.github/workflows/kb.yml`이 매일 새벽 3시(한국 시간)에 Claude Code(`claude -p`)로 바뀐 노트만 정리해 `kb/`와 `wiki/`를 커밋합니다. 저장소 Secrets에 `CLAUDE_CODE_OAUTH_TOKEN`(`claude setup-token`)이 필요합니다. 속성에 `ai: false`가 있는 노트는 정리와 질문에서 빠집니다.

## 구조

```
src/
  storage/        기기 저장 (IndexedDB)
  sync/           3-way 동기화(SyncEngine), GitHub 전송(GitHubRemote, 커밋 하나로 올리기), 첨부·kb 받기(extras)
  lib/            링크, 검색, 속성, 카드, 그래프, 병합(merge), 표(table), 관련 노트(related), AI 질문 자료(ask), 템플릿, zip
  components/     Editor(+livePreview), Preview, InfoPanel, Panels, GraphView, AskView, Settings
tests/            자동 테스트
```

## 알려진 한계

- 앱이 닫혀 있으면 동기화하지 않음 (백그라운드 동기화 없음)
- 바로 붙은 두 줄을 두 기기에서 고치면 자동 병합 대신 충돌 사본
- 그래프는 노트 수백 개까지 적합
- 브라우저 데이터를 지우면 동기화되지 않은 노트는 복구 불가
