/* 映屿内置离线片单示例。可独立运行，luma:clip: 链接仅供映屿定位本地试播节选。 */
var WidgetMetadata = {
  id: "studio.luma.showcase",
  title: "光影漫游",
  version: "1.1.0",
  requiredVersion: "0.0.1",
  description: "从清晨的山谷出发，跟着八部动画短片漫游到星海。",
  globalParams: [{
    name: "genre", title: "类型", type: "enumeration",
    enumOptions: [
      { title: "全部类型", value: "all" }, { title: "奇幻", value: "奇幻" },
      { title: "喜剧", value: "喜剧" }, { title: "科幻", value: "科幻" },
      { title: "冒险", value: "冒险" }, { title: "动作", value: "动作" },
      { title: "日常", value: "日常" }, { title: "惊悚", value: "惊悚" }
    ]
  }],
  modules: [{
    id: "picks", title: "短片精选", functionName: "loadList",
    params: [
      { name: "page", title: "页码", type: "page" },
      { name: "count", title: "每页数量", type: "count", value: "4" }
    ]
  }, {
    id: "timeline", title: "光影年表", functionName: "loadTimeline",
    params: [
      { name: "page", title: "页码", type: "page", startPage: 0 },
      { name: "count", title: "每页数量", type: "count", value: "3" },
      { name: "order", title: "年份排序", type: "enumeration", enumOptions: [
        { title: "从新到旧", value: "new" }, { title: "从旧到新", value: "old" }
      ] }
    ]
  }],
  search: {
    id: "search", title: "搜索短片", functionName: "search",
    params: [
      { name: "keyword", title: "片名、年份或类型", type: "input" },
      { name: "page", title: "页码", type: "page" },
      { name: "count", title: "每页数量", type: "count", value: "4" }
    ]
  }
};

const showcaseClips = [
  ["spring", "春之序曲", "Spring", "2019", "奇幻 冒险", "听听雪山醒来的第一声。",
    "牧羊女孩与小狗趁着晨雾走进深谷。要让冰封的山峦再度苏醒，她得先唤醒沉睡的古老精灵。"],
  ["coffee", "咖啡快跑", "Coffee Run", "2020", "喜剧 日常", "追着咖啡香，跑一趟旧时光。",
    "一杯咖啡唤醒了记忆。她跑过熟悉的街角、地铁和咖啡馆，回望一段已经结束的关系。"],
  ["wing", "飞行计划", "Wing It!", "2023", "喜剧 冒险", "先起飞，计划书路上补！",
    "一位一丝不苟的工程师，遇上一位渴望飞行的冒失搭档。两人还没准备好，飞船已经离地了。"],
  ["sing", "奇点", "Singularity", "2026", "科幻 奇幻", "跟着一粒微光去找家。",
    "冰雪家园被神秘的天象吞没，一只小生灵踏上旅途，在星尘与发光的族群之间寻找新的归宿。"],
  ["hero", "英雄", "Hero", "2018", "动作 奇幻", "看笔锋一转，整座小镇开跑。",
    "一座危机四伏的小镇，一个并不起眼的身影。手绘笔触中的追逐与抉择，让英雄有了另一种模样。"],
  ["sprite", "精灵惊魂", "Sprite Fright", "2021", "喜剧 惊悚", "小心蘑菇丛里的可爱陷阱。",
    "一群年轻人闯进偏远的森林，在蘑菇丛里遇见了小精灵。这场露营，和他们原本的计划有点不一样。"],
  ["charge", "最后的电量", "Charge", "2022", "科幻 动作", "为女儿，和最后一格电赛跑。",
    "能源紧缺的未来，一位父亲独自潜入机器人看守的工厂，试图为生病的女儿找到救命的电源。"],
  ["cosmos", "宇宙洗衣店", "Cosmos Laundromat", "2015", "奇幻 冒险", "借绵羊的眼睛，再活一次。",
    "在一座荒凉的小岛上，绵羊弗兰克遇见了神秘的推销员。他得到一次机会，可以用不同的身份重新体验世界。"]
].map(([id, title, en, year, genres, subtitle, description]) =>
  ({ id, title, en, year, genres, subtitle, description }));

function showcaseCard({ id, title, subtitle }) {
  return { id, type: "url", title, subtitle, link: "luma:clip:" + id };
}

function showcaseGenre(genre) {
  return showcaseClips.filter(clip => !genre || genre === "all" || clip.genres.split(" ").includes(genre));
}

function showcasePage(clips, page = "1", count = "4") {
  const n = Number(page), size = Number(count);
  if (!Number.isSafeInteger(n) || n < 1 || !Number.isInteger(size) || size < 1 || size > 32) {
    throw new Error("请检查页码和每页数量");
  }
  return clips.slice((n - 1) * size, n * size).map(showcaseCard);
}

async function loadList({ page, count, genre } = {}) {
  return showcasePage(showcaseGenre(genre), page, count);
}

function loadTimeline({ page = "0", count = "3", genre, order = "new" } = {}) {
  if (order !== "new" && order !== "old") throw new Error("无法识别的年份排序");
  const clips = showcaseGenre(genre);
  clips.sort((a, b) => (Number(a.year) - Number(b.year)) * (order === "old" ? 1 : -1));
  return showcasePage(clips, Number(page) + 1, count).map(card => {
    const clip = showcaseClips.find(c => c.id === card.id);
    return { ...card, subtitle: clip.year + " · " + clip.genres.split(" ").join(" / ") };
  });
}

function search({ keyword = "", page, count, genre } = {}) {
  const query = keyword.trim().toLowerCase();
  const matches = showcaseGenre(genre).filter(clip =>
    [clip.title, clip.en, clip.year, clip.genres].some(text => text.toLowerCase().includes(query)));
  return showcasePage(matches, page, count);
}

function loadDetail(link) {
  if (typeof link !== "string" || !/^luma:clip:[A-Za-z0-9_-]{1,64}$/.test(link)) {
    throw new Error("无法识别的映屿短片链接");
  }
  const clip = showcaseClips.find(item => link === "luma:clip:" + item.id);
  return clip ? { ...showcaseCard(clip), description: clip.description } : [];
}
