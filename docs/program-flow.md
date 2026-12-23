# 프로그램 구동 흐름 — 뮤즈 이음

기준: 앱 진입점 `app/index.html` → `app/js/app.js`
(PC용 `tools/build-score.js`도 같은 앱을 헤드리스 브라우저로 열어 똑같은 흐름을 탑니다.)

## 흐름 요약

1. **시작**: `index.html`이 라이브러리(Tesseract.js, jsPDF)와 앱 스크립트를 불러오고, `sw.js`(서비스 워커)가 앱 파일을 캐시해 오프라인에서도 동작하게 합니다.
2. **입력**: 사용자가 악보 조각 이미지 2~50장을 고르면 `addFiles`가 목록에 담고, "악보 만들기"를 누르면 `build`가 시작됩니다.
3. **조각 분석** (`engine.js` `analyze`): 이미지마다 색 점·UI 띠를 지우고 기울기를 바로잡은 뒤, 오선을 찾아 악보 줄(시스템) 단위로 나눕니다.
4. **줄 정보**: 줄마다 띠 구분, 제목 유무, 마디 수, 비교용 지도를 만들고, 마디 번호를 OCR(`ocr.js`)로 읽습니다.
5. **정렬**: 같은 줄을 여러 번 찍은 조각을 하나로 묶고, 마디 번호 → 제목 → 앞뒤 조각 → 빠진 구간 순서로 위치를 정합니다. 빠진 마디는 경고와 함께 빈칸으로 둡니다.
6. **정리**: 옆 줄에서 넘어온 사본만 지우고 줄 이미지를 잘라냅니다. 음표·기호는 지우지 않습니다.
7. **배치·출력** (`layout.js`): A4에 배치하고 로고를 넣습니다. `kids.js`가 오선을 검고 또렷하게 다시 긋고, 초등학생용이면 음표 머리도 키웁니다. 그다음 PDF로 저장·공유하거나 인쇄합니다.

## 플로우차트

```mermaid
flowchart TD
    %% ---------------- 시작 ----------------
    subgraph S0["1. 앱 시작"]
        A0(["사용자가 앱 열기<br/>app/index.html"])
        A1["라이브러리 로드<br/>vendor/tesseract.min.js, jspdf.umd.min.js"]
        A2["앱 스크립트 로드<br/>engine.js, layout.js, kids.js, ocr.js, app.js"]
        A3["서비스 워커 등록<br/>app.js load 이벤트 → sw.js"]
        A4[("Cache Storage<br/>sw.js install: 앱 파일 저장")]
        A5{"홈 화면 설치 가능?<br/>app.js beforeinstallprompt"}
        A6["설치 안내 표시<br/>installHint"]
        A0 --> A1 --> A2 --> A3 --> A4
        A2 --> A5
        A5 -->|예| A6
    end

    %% ---------------- 입력 ----------------
    subgraph S1["2. 조각 이미지 입력"]
        B0["이미지 선택 또는 끌어놓기<br/>app.js fileInput change / drop"]
        B1["목록에 추가, 중복 파일 제외<br/>app.js addFiles"]
        B2{"50장 초과?"}
        B3["앞 50장만 사용"]
        B4["썸네일·장수 표시<br/>app.js renderFiles"]
        B5{"2장 이상?"}
        B6["악보 만들기 버튼 클릭<br/>app.js build"]
        B0 --> B1 --> B2
        B2 -->|예| B3 --> B4
        B2 -->|아니오| B4
        B4 --> B5
        B5 -->|아니오| B0
        B5 -->|예| B6
    end

    PC(["PC 실행<br/>tools/build-score.js"]) -.->|헤드리스 Chrome으로 같은 화면 조작| B0

    %% ---------------- OCR 준비 ----------------
    subgraph S2["3. 숫자 인식기 준비"]
        C0["OCR 워커 준비<br/>ocr.js warmup → getWorker"]
        C1[("IndexedDB / 캐시<br/>eng.traineddata.gz")]
        C2{"준비 성공?"}
        C3["OCR 없이 진행<br/>경고 추가"]
        C0 <--> C1
        C0 --> C2
        C2 -->|아니오| C3
    end
    B6 --> C0

    %% ---------------- 조각 분석 ----------------
    subgraph S3["4. 조각 분석 — engine.js analyze"]
        D0["캡처 순서 정하기<br/>captureOrder, naturalKey"]
        D1["이미지 읽기·축소<br/>decodeFile, rasterize"]
        D2["색 점 지우기, 회색조<br/>grayAndDecolor"]
        D3["가장자리 UI 띠 지우기<br/>clearEdgeBars"]
        D4["잉크 기준값<br/>otsu"]
        D5{"기울어짐?<br/>estimateSkew"}
        D6["회전 보정<br/>rotateGray"]
        D7["오선 5줄 찾기<br/>findStaves, staffExtent"]
        D8{"오선 있음?"}
        D9["조각 전체를 한 덩어리로"]
        D10["보표를 악보 줄로 묶기<br/>groupSystems"]
        D11["줄 사이 영역 나누기<br/>analyze 내부 split"]
        D12{"다음 조각?"}
        D0 --> D1 --> D2 --> D3 --> D4 --> D5
        D5 -->|예| D6 --> D7
        D5 -->|아니오| D7
        D7 --> D8
        D8 -->|아니오| D9 --> D11
        D8 -->|예| D10 --> D11
        D11 --> D12
        D12 -->|예| D1
    end
    C2 -->|예| D0
    C3 --> D0

    %% ---------------- 줄 정보 ----------------
    subgraph S4["5. 줄별 정보 만들기"]
        E0["가로 띠 구분<br/>computeBands"]
        E1["제목 유무<br/>detectTitle"]
        E2["마디 수 세기<br/>countMeasures, columnCoverage"]
        E3["비교용 밀도 지도<br/>signature, densityMap"]
        E4["마디번호 칸 잘라내기<br/>measureNumberCrop, stripBoxLines"]
        E5["숫자 읽기<br/>ocr.js readDigits"]
        E6{"숫자·신뢰도 통과?"}
        E7["마디 번호 확정<br/>S.number"]
        E8["번호 없음으로 둠"]
        E0 --> E1 --> E2 --> E3 --> E4 --> E5 --> E6
        E6 -->|예| E7
        E6 -->|아니오| E8
    end
    D12 -->|아니오| E0

    %% ---------------- 정렬 ----------------
    subgraph S5["6. 중복 제거와 순서 결정"]
        F0["줄끼리 유사도 비교<br/>systemSimilarity, subMap, pearson"]
        F1{"같은 줄?<br/>번호 같음 또는 유사도 높음"}
        F2["한 묶음으로 합치기<br/>union-find parent"]
        F3["묶음마다 대표 선택<br/>quality 점수"]
        F4{"정렬 기준"}
        F5["마디 번호 순"]
        F6["제목 있는 줄 = 1마디"]
        F7["앞뒤 조각 번호로 추정<br/>keySource neighbor"]
        F8["빠진 구간에 마디 수 맞춰 채움<br/>inferredStart"]
        F9{"마디가 비는 곳?"}
        F10["경고 + 빈칸 자리 기록<br/>gapsAfter"]
        F0 --> F1
        F1 -->|예| F2 --> F3
        F1 -->|아니오| F3
        F3 --> F4
        F4 -->|OCR 번호| F5
        F4 -->|제목| F6
        F4 -->|번호 없음| F7 --> F8
        F5 --> F9
        F6 --> F9
        F8 --> F9
        F9 -->|예| F10
    end
    E7 --> F0
    E8 --> F0

    %% ---------------- 정리 ----------------
    subgraph S6["7. 잔여 표시 정리와 잘라내기"]
        G0["이웃 줄 사이 사본 찾기<br/>removeEchoes, bandSegments, bandEcho"]
        G1{"원본이 옆 줄에 있고<br/>이쪽이 사본?<br/>echoBand, localGap"}
        G2["사본 조각만 흰색 처리<br/>S.erase"]
        G3["줄 이미지 잘라내기·명암 정리<br/>cropSystem, levels, thumbnail"]
        G4["빠진 마디 빈칸 이미지<br/>makePlaceholder"]
        G0 --> G1
        G1 -->|예| G2 --> G3
        G1 -->|아니오 = 남김| G3
        G3 --> G4
    end
    F9 -->|아니오| G0
    F10 --> G0

    %% ---------------- 배치·출력 ----------------
    subgraph S7["8. 화면 표시와 A4 배치 — app.js rerender"]
        H0["사용할 줄 목록<br/>app.js activeSystems"]
        H1{"초등학생용 체크?"}
        H2["오선 진하게 + 음표 머리 키우고 진하게<br/>kids.js enhance → darkenStaffLines, findNoteheads"]
        H2b["오선만 진하게<br/>kids.js boldStaff → darkenStaffLines"]
        H3["쪽 나누기·크기 맞춤<br/>layout.js renderPages → paginate"]
        H4["A4 그리기, 로고·쪽 번호<br/>layout.js draw"]
        H5["미리보기·경고·순서 목록<br/>app.js renderList"]
        H6{"순서 수정 / 옵션 변경?<br/>move, sizeSelect, logoCheck, kidsCheck"}
        H0 --> H1
        H1 -->|예| H2 --> H3
        H1 -->|아니오| H2b --> H3
        H3 --> H4 --> H5 --> H6
        H6 -->|예| H0
    end
    G4 --> H0

    %% ---------------- 저장 ----------------
    subgraph S8["9. 저장과 인쇄"]
        I0{"어떤 버튼?"}
        I1["PDF 만들기<br/>app.js makePdfBlob → layout.js makePdf"]
        I2{"모바일에서 공유 가능?<br/>navigator.canShare"}
        I3["공유 시트로 보내기<br/>navigator.share"]
        I4[("PDF 파일 저장<br/>제목.pdf 또는 제목_e.pdf")]
        I5["인쇄 영역 출력<br/>window.print, printArea"]
        I0 -->|PDF 저장/공유| I1 --> I2
        I2 -->|예| I3
        I2 -->|아니오| I4
        I0 -->|인쇄| I5
    end
    H6 -->|아니오| I0

    PC -.->|output 폴더에 기록| I4
```

## 파일별 역할

| 파일 | 역할 | 주요 함수 |
|---|---|---|
| `app/index.html` | 화면 구조, 스크립트 로드 | — |
| `app/js/app.js` | 화면 동작, 흐름 제어 | `addFiles`, `build`, `rerender`, `activeSystems`, `renderList`, `makePdfBlob` |
| `app/js/engine.js` | 조각 분석, 정렬, 정리 | `analyze`, `findStaves`, `groupSystems`, `measureNumberCrop`, `systemSimilarity`, `removeEchoes`, `cropSystem`, `makePlaceholder` |
| `app/js/ocr.js` | 마디 번호 숫자 인식 | `getWorker`, `readDigits`, `warmup` |
| `app/js/kids.js` | 오선 진하게 긋기, 초등학생용 음표 머리 강조 | `boldStaff`, `darkenStaffLines`, `enhance`, `findNoteheads` |
| `app/js/layout.js` | A4 배치, PDF | `renderPages`, `paginate`, `draw`, `makePdf` |
| `app/sw.js` | 오프라인 캐시 | `install`, `activate`, `fetch` 이벤트 |
| `tools/build-score.js` | PC에서 폴더 → PDF (`--e`는 초등학생용) | 헤드리스 Chrome으로 앱 실행 |
