/**
 * TapTap 线的**包体元信息 + 启动页（闪屏）**生成。
 *
 * ## 主人拍板的两条
 *
 * 1. **厂商名称 = 「正好一刃工作室」**
 *    —— 入驻用名，不可自改、不得用游戏名或个人姓名。
 *    游戏标题仍是「切得刚刚好」，两者不要混。
 * 2. **适龄分级 = 12+，且启动页显著位置必须有适龄标识**
 *    —— 官方《小游戏行为规范》第二章第一节第 2 项：
 *    「需在游戏启动页、应用商店页显著位置标注适龄标识（如'8+''12+''16+'），
 *    标识标准参考《网络游戏适龄提示规范》」，适用范围**明确包含 H5**。
 *    未落实 = 轻度违规，24 小时内补充标识。
 *
 * ## 标识素材
 *
 * **自绘**（不引入任何外部图片，避开版权与素材来源问题）：
 * TapTap 官方未在本线可查的文档里给出可下载的适龄标识图样，
 * 官方口径是「参考《网络游戏适龄提示规范》」（CADPA 团体标准）的样式，
 * 但没有公开的规格页/素材下载页。因此这里自绘一个「12+」标识，
 * **标注「自绘，待官方规范核对」**（见 docs/taptap/上架清单.md）。
 */

/** 厂商名称（主人拍板；入驻用名，不可自改） */
export const PUBLISHER_NAME = '正好一刃工作室';

/** 适龄分级（主人拍板：12+） */
export const AGE_RATING = '12+';

/**
 * 自绘的适龄标识（SVG 字符串）。
 * 形制：深色圆角方块 + 白色「12+」+ 下方「适龄提示」小字。
 * @param {string} age 如 '12+'
 */
export function ageBadgeSvg(age = AGE_RATING, opts = {}) {
  const width = opts.width ?? 220;
  const height = opts.height ?? 120;
  const dark = opts.dark ?? '#2B211B';
  const light = opts.light ?? '#FFFFFF';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="适龄提示 ${age}">
  <rect x="2" y="2" width="${width - 4}" height="${height - 4}" rx="20" ry="20" fill="${dark}"/>
  <text x="${width / 2}" y="${height * 0.56}" fill="${light}" font-family="'PingFang SC','Microsoft YaHei',sans-serif" font-size="${height * 0.46}" font-weight="800" text-anchor="middle">${age}</text>
  <text x="${width / 2}" y="${height * 0.85}" fill="${light}" fill-opacity="0.85" font-family="'PingFang SC','Microsoft YaHei',sans-serif" font-size="${height * 0.17}" text-anchor="middle">适龄提示</text>
</svg>`;
}

/**
 * 生成 TapTap H5 包的**启动页（闪屏）**HTML。
 *
 * 为什么用「独立启动页」而不是游戏内的浮层：
 *   - 官方要求的是「**游戏启动页**」——包体入口这一屏（游戏内主菜单是它**之后**的一层，
 *     两者职责分开，本线不动游戏内主菜单布局，也不改 core）；
 *   - 启动页是**纯静态页**，不依赖游戏引擎，因此 12+ 标识在第一屏就在，
 *     不会被游戏画布/闪屏动画立刻盖掉。
 *
 * @param {object} opts
 * @param {string} opts.title 游戏标题（「切得刚刚好」）
 * @param {string} opts.slogan 一句话玩法
 * @param {string} opts.publisher 厂商名称
 * @param {string} opts.age 适龄分级
 * @param {number} opts.autoMs 自动进入游戏的等待毫秒
 */
export function buildSplashHtml({
  title,
  slogan,
  publisher = PUBLISHER_NAME,
  age = AGE_RATING,
  autoMs = 1600,
}) {
  const badge = ageBadgeSvg(age, { width: 168, height: 92 });
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover"
    />
    <title>${title}</title>
    <style>
      :root { color-scheme: light; }
      html, body {
        margin: 0;
        padding: 0;
        height: 100%;
        overflow: hidden;
        background: #fff8f0;
        font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
        -webkit-tap-highlight-color: transparent;
      }
      #splash {
        position: fixed;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 14px;
        background: #fff8f0;
        color: #2b211b;
      }
      /* 适龄标识：固定在**右上角显著位置**，整屏可见，不随任何动画消失 */
      #age {
        position: absolute;
        top: calc(env(safe-area-inset-top, 0px) + 24px);
        right: 24px;
        line-height: 0;
      }
      #title {
        font-size: 60px;
        font-weight: 800;
        letter-spacing: 2px;
        color: #ff7f50;
        text-shadow: 0 3px 0 #ffffff;
      }
      #slogan {
        font-size: 26px;
        font-weight: 600;
        color: #6b5b4c;
      }
      #publisher {
        position: absolute;
        left: 0;
        right: 0;
        bottom: calc(env(safe-area-inset-bottom, 0px) + 28px);
        text-align: center;
        font-size: 15px;
        color: #9b8b7d;
      }
      #enter {
        margin-top: 26px;
        padding: 14px 40px;
        border: none;
        border-radius: 999px;
        background: #ff7f50;
        color: #fff;
        font-size: 22px;
        font-weight: 700;
        cursor: pointer;
      }
      #hint {
        font-size: 14px;
        color: #b3a294;
      }
    </style>
  </head>
  <body>
    <div id="splash">
      <!-- 适龄标识（自绘，待官方规范核对）——显著位置，整屏可见 -->
      <div id="age">${badge}</div>
      <div id="title">${title}</div>
      <div id="slogan">${slogan}</div>
      <button id="enter" type="button">进入游戏</button>
      <div id="hint">轻触屏幕即可开始</div>
      <div id="publisher">${publisher}</div>
    </div>
    <script>
      // 启动页 → 游戏页（相对路径，平台把包解到嵌套目录也能跳对）
      var TARGET = './app.html';
      var done = false;
      function go() {
        if (done) return;
        done = true;
        location.replace(TARGET);
      }
      document.getElementById('enter').addEventListener('click', go);
      document.addEventListener('touchstart', go, { passive: true });
      document.addEventListener('click', go);
      // 自动进入（最长 ${autoMs}ms 后必进，兜底不会把玩家卡在启动页）
      setTimeout(go, ${autoMs});
    </script>
  </body>
</html>
`;
}

/**
 * 包体里的厂商 / 合规元信息（机器可读，随包走，便于复核）。
 * 这不是平台要求的文件 —— 只是把「包里出现在哪」这件事固定下来。
 */
export function buildPublisherJson({ title, publisher = PUBLISHER_NAME, age = AGE_RATING }) {
  return `${JSON.stringify(
    {
      title,
      publisher,
      ageRating: age,
      ageBadge: '自绘（scripts/taptap-meta.mjs）——待官方规范核对',
      splash: 'game/index.html（启动页，含适龄标识）',
      entry: 'game/app.html（游戏本体）',
    },
    null,
    2,
  )}\n`;
}
