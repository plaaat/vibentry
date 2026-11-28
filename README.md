# Vibentry — 초등 SW·AI 교육용 엔트리 AI 바이브코딩 IDE

> **2022 개정 교육과정 초등 5~6학년 실과 SW·AI 교육**을 위한 AI 바이브코딩 통합 개발 환경입니다.  
> 공식 **EntryJS** 블록 코딩 엔진 위에서 초등학생이 지루한 기초 세팅 마찰 없이 핵심 알고리즘 원리(**순차 · 반복 · 선택 · 변수 · 신호**)를 스스로 탐구·수정·디버깅할 수 있도록 설계했습니다.

- **GitHub 저장소**: [https://github.com/plaaat/vibentry](https://github.com/plaaat/vibentry)

![Vibentry 실행 화면](./vibentry-edu-verified.png)

---

## 주요 특징

### 1. 초등학생 눈높이 학습 모드 3종 & 알고리즘 풀이 노트
- **🔍 원리 배우기**: 완성 예시 블록과 함께 **알고리즘 풀이 노트**(핵심 개념 배지, 차근차근 순서, *"왜 이렇게 동작할까요?"* 설명, *"직접 바꿔보기 미션"*) 제공
- **🧩 뼈대 만들기**: 배경·좌표·초기화·기본 이동 등 번거로운 세팅은 AI가 빠르게 구성하고, 핵심 알고리즘(조건 판단, 점수 처리, 반복 규칙 등)은 학생이 직접 완성하도록 유도
- **🧭 디버깅 코치**: 기존 학생 블록을 바로 덮어쓰지 않고 오류 원인과 단계별 힌트를 안내한 뒤, 학생이 원할 때만 수정 예시 적용
- **성취기준 연계 원클릭 시작 카드 3종**:
  1. `[순차·반복]` 규칙적인 도형(정사각형·정삼각형·정오각형) 그리기
  2. `[선택·변수]` 정답에 따라 반응하는 퀴즈 게임 뼈대 만들기
  3. `[디버깅·문제해결]` 내 프로젝트 블록 오류 찾아 고치기

### 2. API 키 없이 바로 체험하는 무키(No-API-Key) 스마트 체험 모드
- 별도 API 키를 입력하지 않아도 상단 `체험 모드 · API 키 없이 실행 중` 배지 상태로 학습 모드 전환, 실시간 스트리밍 연출, 실제 `EntryJS` 블록 생성·실행, 풀이 노트, 1클릭 되돌리기를 모두 체험할 수 있습니다.
- 교사/고급 설정에서 **Google Gemini**, **OpenAI**, **Anthropic Claude**, **Local Ollama** API를 연결하면 실시간 LLM 생성도 바로 사용할 수 있습니다.

### 3. 에이전트 하네스 신뢰성 & 1클릭 되돌리기
- **실시간 역컴파일 컨텍스트**: 현재 선택된 오브젝트의 엔트리 블록을 간결한 의사코드로 역해석해 AI 컨텍스트에 반영
- **사전 드라이런 검증(`validatePatchDryRun`) & 자가 수정(Self-Repair)**: 파싱 오류, 미지원 블록, 미선언 변수/리스트/신호/장면 참조, `480×270` 안전 영역 이탈을 사전 차단하고 오류 시 최대 2회 자동 수정 재요청
- **스냅샷 스택 & 1클릭 되돌리기**: 패치 적용 직전 프로젝트 상태를 최대 10개까지 저장해 `"이 적용 되돌리기"` 버튼으로 즉시 복원

### 4. `.ent` 프로젝트 완벽 호환 & 변경 사항 보호
- **`.ent` (TAR.GZ) 아카이브 완전 지원**: POSIX ustar `prefix`, PAX(`x`/`g`), GNU LongLink(`L`) 파싱과 커스텀 PNG/SVG 스프라이트·썸네일·사운드 분리 재연결 및 재내보내기 바이너리 내장 지원
- **미저장 변경 보호("저장할까요?")**: 프로젝트 편집 후 창을 닫거나 새 `.ent` 파일을 열 때 `저장 후 진행` / `저장하지 않고 진행` / `취소` 확인 제공

### 5. Windows 단일 포터블 `.exe` 데스크톱 앱
- `file://` 로딩 시 발생하는 `EntryJS` 정적 에셋·브라우저 `Cache Storage` 제약을 피하기 위해, Electron 메인 프로세스 내부에 Node 기본 `http` 기반 **로컬 정적 서버(`127.0.0.1`, 동적 포트)**를 내장해 단일 포터블 실행 파일(`Vibentry-Portable.exe`)로 패키징할 수 있습니다.

---

## 시작하기 (개발 및 실행)

### 요구 사항
- **Node.js**: `>= 22.12.0` (권장 v22 LTS 이상)
- **pnpm**: `>= 10` (본 저장소는 `pnpm` 12 기준 설정 포함)

### 설치 및 웹 개발 실행
```bash
pnpm install
pnpm run dev
```

### Electron 데스크톱 개발 실행
```bash
pnpm run electron:dev
```

### 프로덕션 빌드 & Windows 포터블 `.exe` 생성
```bash
# 웹 프로덕션 빌드 + Electron 메인/프리로드 컴파일
pnpm run electron:build

# Windows x64 단일 포터블 실행 파일 생성 -> release/Vibentry-Portable.exe
pnpm run dist:win
```

---

## 검증 및 테스트

```bash
# 린트 검사
pnpm run lint

# .ent (POSIX ustar / PAX / GNU LongLink / gzip) 왕복 테스트
pnpm run test:roundtrip

# Playwright 기반 전체 19개 웹 E2E 테스트 스위트
pnpm run test:e2e

# Electron 내장 정적 서버 및 실제 Electron 런타임 스모크 테스트
pnpm exec tsx test_electron.ts
```

---

## 저작권 및 오픈소스 라이선스 고지 (Copyright & Notices)

### Vibentry 프로젝트
- **저장소**: [https://github.com/plaaat/vibentry](https://github.com/plaaat/vibentry)
- **라이선스**: **Apache License 2.0** (자세한 전문은 루트 [LICENSE](./LICENSE) 및 [NOTICE](./NOTICE) 파일 참고)

### 기반 엔진: EntryJS
- **프로젝트**: [EntryJS (`@entrylabs/entry`)](https://github.com/entrylabs/entryjs) · 공식 사이트: [https://playentry.org](https://playentry.org)
- **저작권**: `Copyright 2015 Entry Labs` · `Copyright © Entry Korea corp and other contributors`
- **라이선스**: **Apache License 2.0**
- Apache License 2.0 제4조에 따라 `public/entryjs/` 내부에 원저작권자의 [`LICENSE`](./public/entryjs/LICENSE), [`NOTICE`](./public/entryjs/NOTICE), [`COPYING`](./public/entryjs/COPYING) 전문을 함께 배포하며, `EntryJS` 하위 구성요소(`Blockly`, `Collision-Detection-for-EaselJS`, `CanvasInput`, `Context.js`)의 귀속 고지를 루트 [NOTICE](./NOTICE) 및 앱 내 `정보 · 저작권` 창에도 보존했습니다.
- `public/entryjs/dist/` 번들은 원본 수정 없이 그대로 사용하며, 스타일 레이어링 및 IDE 기능은 `public/entryjs-layered.css`, `src/`, `electron/`에 별도 구현했습니다. Vibentry는 Entry Korea(네이버 커넥트재단)의 공식 제품이나 제휴 프로젝트가 아닙니다.

### 주요 포함 오픈소스 라이브러리
| 라이브러리 | 용도 | 라이선스 | 저장소 / 출처 |
| :--- | :--- | :---: | :--- |
| `@entrylabs/entry` (`4.0.23`) | 엔트리 블록 코딩 엔진 | `Apache-2.0` | [entrylabs/entryjs](https://github.com/entrylabs/entryjs) |
| `@entrylabs/tool` (`2.0.9`) | 엔트리 UI 보조 도구 | `MIT` | [entrylabs/entry-tool](https://github.com/entrylabs/entry-tool) |
| `React` / `React DOM` (`18.3.1`) | 웹 UI 프레임워크 | `MIT` | [facebook/react](https://github.com/facebook/react) |
| `Electron` (`45.5.0`) | 데스크톱 앱 런타임 | `MIT` | [electron/electron](https://github.com/electron/electron) |
| `Vite` (`8.3.x`) | 프론트엔드 번들러 | `MIT` | [vitejs/vite](https://github.com/vitejs/vite) |
| `Tailwind CSS` (`4.3.x`) | 유틸리티 CSS | `MIT` | [tailwindlabs/tailwindcss](https://github.com/tailwindlabs/tailwindcss) |
| `Zustand` (`5.0.x`) | 상태 관리 | `MIT` | [pmndrs/zustand](https://github.com/pmndrs/zustand) |
| `fflate` (`0.8.3`) | 인메모리 `.ent` GZIP 압축/해제 | `MIT` | [101arrowz/fflate](https://github.com/101arrowz/fflate) |
| `Lucide Icons` (`1.50.0`) | UI 아이콘 | `ISC` | [lucide-icons/lucide](https://github.com/lucide-icons/lucide) |
| `jQuery` (`4.0.0`) | EntryJS 호환 DOM 유틸리티 | `MIT` | [jquery/jquery](https://github.com/jquery/jquery) |
