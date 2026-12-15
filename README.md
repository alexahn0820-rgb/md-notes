# MD 노트 (시제품)

`마크다운 노트 앱 개발 계획서.md`의 시제품 범위를 구현한 PWA입니다. 휴대폰과 PC 브라우저에서 같은 앱을 쓰고, 노트는 GitHub 비공개 저장소에 `.md` 파일로 동기화됩니다.

## 기능

| 기능 | 내용 |
| --- | --- |
| 노트 관리 | 생성, 수정, 삭제, 제목 변경(`폴더/제목` 입력 시 폴더 이동), 0.5초 지연 자동 저장 |
| 편집 | CodeMirror 6 마크다운 편집, 보기(미리보기) 전환, 한글 조합 중 외부 덮어쓰기 방지, 휴대폰용 입력 도구줄 |
| 링크 | `[[링크]]` 클릭 이동(없으면 새로 만듦), `[[` 입력 시 자동완성, 백링크 |
| 검색 | 한글 포함 전체 검색(여러 단어 AND, 제목 일치 우선) |
| 오프라인 | 서비스 워커로 한 번 접속 후 인터넷 없이 실행·편집 |
| 동기화 | GitHub REST API. 앱 시작, 화면 복귀, 상태 버튼, 편집 종료 5초 후, 네트워크 복귀 시 |
| 충돌 | 덮어쓰지 않고 `제목 (충돌 YYYY-MM-DD HHmm).md` 사본 생성, 삭제 vs 수정은 수정본 유지 |
| 백업 | 설정 → zip으로 내보내기 |

## 개발

```bash
npm install
npm run dev      # http://localhost:5173 (같은 Wi‑Fi의 휴대폰은 표시되는 Network 주소로 접속)
npm test         # 동기화·링크·검색 자동 테스트
npm run build    # dist/ 에 정적 파일 생성
```

> 같은 Wi‑Fi에서 `http://` 주소로 열면 편집은 되지만, 홈 화면 설치와 오프라인 기능은 **HTTPS**에서만 동작합니다.

## 배포 (HTTPS)

`dist/`는 정적 파일이라 어디에나 올릴 수 있습니다. 기본으로 GitHub Pages 워크플로(`.github/workflows/deploy.yml`)가 들어 있습니다.

1. 코드용 저장소를 만들고 이 폴더를 `main` 브랜치로 push
2. 저장소 Settings → Pages → Source: **GitHub Actions**
3. push할 때마다 자동 배포 → `https://<사용자>.github.io/<저장소>/`

(코드에는 토큰 등 비밀 정보가 없습니다. 무료 계정의 GitHub Pages는 공개 저장소가 필요합니다. 코드를 비공개로 두려면 Cloudflare Pages나 Netlify에 `dist/`를 올리세요.)

## 휴대폰에 설치

- 아이폰: Safari로 배포 주소 열기 → 공유 → **홈 화면에 추가**
- 안드로이드: Chrome으로 열기 → ⋮ → **앱 설치** / **홈 화면에 추가**

## 동기화 설정

1. 노트용 **비공개** 저장소를 하나 만듭니다(비어 있어도 됨).
2. GitHub → Settings → Developer settings → Fine-grained tokens → 노트 저장소 하나만 선택, **Contents: Read and write**, 만료일 설정.
3. 앱 → 설정에 소유자/저장소/토큰 입력 → 연결 테스트 → 저장. PC와 휴대폰 모두 같은 값을 넣습니다.

토큰은 그 기기의 IndexedDB에만 저장되고 코드·로그·커밋에 남지 않습니다.

## 구조

```
src/
  storage/StorageAdapter.ts   기기 내 저장 인터페이스 (IndexedDB 구현, 출시 때 파일 시스템으로 교체)
  sync/SyncAdapter.ts         동기화 인터페이스
  sync/SyncEngine.ts          3-way 동기화 규칙 (sha + 마지막 동기화 내용 비교)
  sync/GitHubRemote.ts        GitHub REST API 전송 계층
  lib/                        링크, 검색, 경로, 마크다운(sanitize), zip
  components/                 Editor(CodeMirror), Preview, Settings
tests/                        동기화 시나리오 15개 + 링크/검색/경로 테스트
```

## 알려진 한계 (계획서의 시제품 제외 항목 포함)

- 백그라운드 동기화 없음: 앱을 열어 둔 동안만 동기화
- 이미지 첨부, 그래프 뷰, 이름 변경 시 링크 자동 수정 없음
- 브라우저 데이터를 지우면 동기화되지 않은 노트는 복구 불가 → 상태가 "동기화됨"인지 확인
