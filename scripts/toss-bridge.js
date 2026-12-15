// 토스 미니앱에서만 쓰는 기능을 게임 코드(번들러 없음)에서 부를 수 있게 window.TossBridge로 노출
import { share, saveBase64Data, openURL, setClipboardText, getTossShareLink, Game, SafeArea, Analytics, loadFullScreenAd, showFullScreenAd, IAP } from '@apps-in-toss/web-framework';

// 토스 앱은 화면 맨 위(상태 표시줄)까지 그리고, 오른쪽 위에 닫기 버튼(... X)을 띄움
// 상태 표시줄 높이를 CSS 변수로 넘겨서 게임 상단을 그만큼 내림
function applySafeArea(i) {
  const s = document.documentElement.style;
  s.setProperty('--sat', (i && i.top ? i.top : 0) + 'px');
  s.setProperty('--sab', (i && i.bottom ? i.bottom : 0) + 'px');
}
document.documentElement.classList.add('in-toss');
try { applySafeArea(SafeArea.get()); SafeArea.subscribe({ onEvent: applySafeArea }); } catch (e) { applySafeArea(null); }

// 광고 그룹 ID와 광고 제거 상품 ID. 콘솔에서 발급받은 실제 값으로 바꿔야 함 (테스트 중에는 테스트 ID 사용)
const AD_IDS = { rewarded: 'ait-ad-test-rewarded-id', interstitial: 'ait-ad-test-interstitial-id' };
const NOADS_SKU = 'remove_ads';

// 전면 광고, 보상형 광고: 미리 불러 두고, 보여준 뒤 다음 광고를 다시 불러옴
const adLoaded = { rewarded: false, interstitial: false };
const adLoading = { rewarded: false, interstitial: false };
function adSupported() { try { return loadFullScreenAd.isSupported() && showFullScreenAd.isSupported(); } catch (e) { return false; } }
function preloadAd(kind) {
  if (!adSupported() || adLoaded[kind] || adLoading[kind]) return;
  adLoading[kind] = true;
  try {
    loadFullScreenAd({
      options: { adGroupId: AD_IDS[kind] },
      onEvent: e => { if (e.type === 'loaded') { adLoaded[kind] = true; adLoading[kind] = false; } },
      onError: () => { adLoading[kind] = false; setTimeout(() => preloadAd(kind), 30000); },
    });
  } catch (e) { adLoading[kind] = false; }
}
// 결과: { shown: 광고가 떴는지, rewarded: 끝까지 봐서 보상 조건을 채웠는지 }
function showAd(kind) {
  return new Promise(resolve => {
    if (!adSupported() || !adLoaded[kind]) { preloadAd(kind); resolve({ shown: false, rewarded: false }); return; }
    adLoaded[kind] = false;
    let rewarded = false, shown = false, done = false;
    const finish = () => { if (done) return; done = true; preloadAd(kind); resolve({ shown, rewarded }); };
    try {
      showFullScreenAd({
        options: { adGroupId: AD_IDS[kind] },
        onEvent: e => {
          if (e.type === 'show' || e.type === 'impression') shown = true;
          else if (e.type === 'userEarnedReward') rewarded = true;
          else if (e.type === 'dismissed' || e.type === 'failedToShow') finish();
        },
        onError: finish,
      });
    } catch (e) { finish(); }
  });
}
if (adSupported()) { preloadAd('rewarded'); preloadAd('interstitial'); }

// 광고 제거 상품 (1회 구매). 지급은 게임 쪽 onGrant 콜백으로 알림
let onGrant = () => {};
function iapOk(fn) { try { return !!(fn && fn.isSupported()); } catch (e) { return false; } }
function buyNoAds() {
  return new Promise(resolve => {
    if (!iapOk(IAP.createOneTimePurchaseOrder)) { resolve(false); return; }
    let cleanup = () => {};
    try {
      cleanup = IAP.createOneTimePurchaseOrder({
        options: { sku: NOADS_SKU, processProductGrant: () => { onGrant(); return true; } },
        onEvent: () => { cleanup(); resolve(true); },
        onError: () => { cleanup(); resolve(false); },
      });
    } catch (e) { resolve(false); }
  });
}
// 결제는 됐는데 지급이 안 된 주문, 이미 산 주문을 확인. 결과: true(보유), false(없음 또는 환불), null(확인 실패)
async function restoreNoAds() {
  try {
    if (iapOk(IAP.getPendingOrders)) {
      const r = await IAP.getPendingOrders();
      const mine = ((r && r.orders) || []).filter(o => o.sku === NOADS_SKU);
      if (mine.length) {
        onGrant();
        for (const o of mine) if (iapOk(IAP.completeProductGrant)) await IAP.completeProductGrant({ params: { orderId: o.orderId } }).catch(() => {});
        return true;
      }
    }
    if (!iapOk(IAP.getCompletedOrRefundedOrders)) return null;
    let key = null, done = 0, refunded = 0;
    for (let i = 0; i < 20; i++) {
      const r = await IAP.getCompletedOrRefundedOrders(key ? { key } : undefined);
      for (const o of (r && r.orders) || []) if (o.sku === NOADS_SKU) { if (o.status === 'COMPLETED') done++; else refunded++; }
      if (!r || !r.hasNext || !r.nextKey) break;
      key = r.nextKey;
    }
    return done > refunded;
  } catch (e) { return null; }
}
async function noAdsPrice() {
  try {
    if (!iapOk(IAP.getProductItemList)) return '';
    const r = await IAP.getProductItemList();
    const p = ((r && r.products) || []).find(x => x.sku === NOADS_SKU);
    return (p && p.displayAmount) || '';
  } catch (e) { return ''; }
}

window.TossBridge = {
  ads: { supported: adSupported, ready: kind => adLoaded[kind], show: showAd },
  iap: { supported: () => iapOk(IAP.createOneTimePurchaseOrder), buy: buyNoAds, restore: restoreNoAds, price: noAdsPrice, onGrant: fn => { onGrant = fn; } },
  share,
  saveBase64Data,
  openURL,
  setClipboardText,
  // 토스 앱에서 이 게임을 바로 여는 공유 링크
  // 리더보드: 엔딩까지 걸린 시간(분)을 올리고, 순위 화면 열기
  submitScore: (score) => Game.setLeaderboardScore({ score: String(score) }).catch(() => undefined),
  openRanking: () => Game.openLeaderboard().catch(() => {}),
  // 플레이 통계 이벤트 (앱인토스 콘솔에서 확인)
  log: (name, params) => { try { Analytics.log({ log_name: name, log_type: 'event', params }).catch(() => {}); } catch (e) {} },
  link: () => getTossShareLink('intoss://dev-idle').catch(() => ''),
};
