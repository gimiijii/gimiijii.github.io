// 사이트 공통 설정.
window.SITE_CONFIG = {
  // 구글 Apps Script 웹 앱 주소. 과제제출 파일을 받는 곳입니다. 비어 있으면 과제제출이 '준비 중'으로 표시됩니다.
  scriptUrl: "",

  // 글과 파일을 보관하는 곳: 이 깃허브 저장소의 data 브랜치.
  // 잠긴 카테고리는 암호화해서, 공개 카테고리는 그대로 저장합니다.
  github: { owner: "gimiijii", repo: "gimiijii.github.io", branch: "data" }
};
