// 사이트 공통 설정.
window.SITE_CONFIG = {
  // 구글 Apps Script 웹 앱 주소. 과제제출과 공개 카테고리(학습게임, 탐구활동지, 학습 시뮬레이션)의 저장소입니다.
  // 비어 있으면 과제제출은 '준비 중', 공개 카테고리는 읽기 전용 빈 화면으로 표시됩니다.
  scriptUrl: "",

  // 잠긴 카테고리(학교 문서, 이지쌤의 아카이브, 연구 아카이브)의 저장소.
  // 암호화된 내용을 이 깃허브 저장소의 data 브랜치에 보관합니다.
  github: { owner: "gimiijii", repo: "gimiijii.github.io", branch: "data" }
};
