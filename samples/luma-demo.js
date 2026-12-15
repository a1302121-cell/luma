// 映屿演示模块 · 字幕与弹幕自检
// 用途：验证外挂字幕（多轨）与弹幕（滚动/顶部/底部）的显示效果。
// 视频用公共测试流，不依赖任何私有站点；字幕与弹幕全部内置，无需联网取数据。
var WidgetMetadata = {
  id: "luma.demo.subtitle.danmu",
  title: "映屿自检 · 字幕弹幕",
  version: "1.0.0",
  requiredVersion: "0.0.1",
  description: "内置字幕与弹幕的演示片单，用来检查字幕多轨切换、弹幕三种模式和描边效果。",
  author: "映屿",
  modules: [
    { id: "check", title: "字幕弹幕自检", functionName: "loadCheck", params: [] },
    { id: "loadResource", title: "播放线路", type: "stream", functionName: "loadResource", params: [] },
    { id: "loadSubtitle", title: "字幕", type: "subtitle", functionName: "loadSubtitle", params: [] },
    { id: "searchDanmu", title: "搜索弹幕番剧", type: "danmu", functionName: "searchDanmu", params: [] },
    { id: "getDetail", title: "弹幕分集", type: "danmu", functionName: "getDetail", params: [] },
    { id: "getComments", title: "弹幕内容", type: "danmu", functionName: "getComments", params: [] }
  ]
};

// 公共测试流：Apple 官方示例 HLS，多码率，系统播放器可直接播。
var DEMO_URL = "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8";

function loadCheck() {
  return [
    {
      id: "demo-check",
      type: "url",
      title: "字幕弹幕自检片",
      subtitle: "内置 2 条字幕 + 3 类弹幕",
      mediaType: "movie",
      description: "点播放后：右上角出现「字幕」与「弹幕」两个按钮。字幕按钮在「简体中文 / English / 字幕 关」之间循环；弹幕按钮控制开关。",
      durationText: "示例流",
      link: "demo-check"
    }
  ];
}

// 字幕入口：返回两条轨道，第一条默认开启。
function loadSubtitle(params) {
  return [
    { title: "简体中文", lang: "zh-CN", isDefault: true, content: SRT_ZH },
    { title: "English", lang: "en", content: SRT_EN }
  ];
}

// 弹幕三段链：搜索番剧 → 分集 → 弹幕。这里全部返回内置数据。
function searchDanmu(params) {
  return { animes: [{ animeId: "demo-anime", animeTitle: params.title || params.seriesName || "字幕弹幕自检片" }] };
}

function getDetail(params) {
  return [
    { episodeId: "demo-ep-1", episodeTitle: "第 1 集", episodeNumber: "1" },
    { episodeId: "demo-ep-2", episodeTitle: "第 2 集", episodeNumber: "2" }
  ];
}

function getComments(params) {
  var mode = params.commentId === "demo-ep-2" ? 2 : 1;
  var rows = [
    [1.5, 1, 16777215, "滚动弹幕：从右往左"],
    [2.2, 1, 16711680, "红色滚动弹幕"],
    [3.0, 5, 16776960, "顶部固定弹幕"],
    [4.0, 4, 65280, "底部固定弹幕"],
    [5.2, 1, 16777215, "描边应该清晰可读"],
    [6.0, 1, 16744192, "暂停时我会停住"],
    [7.4, 5, 16777215, "拖进度条后我会重排"],
    [8.6, 1, 11206655, "第 " + mode + " 集弹幕"],
    [10.0, 1, 16777215, "弹幕按钮可整体关闭"],
    [11.5, 4, 16776960, "底部弹幕不挡进度条"],
    [13.0, 1, 16777215, "这条用来确认滚动速度"],
    [14.5, 1, 16711680, "第二条红色弹幕"],
    [16.0, 5, 16777215, "顶部弹幕居中显示"],
    [18.0, 1, 16777215, "接近结尾的一条"],
    [20.0, 1, 16744192, "循环播放时会重复"]
  ];
  return { comments: rows.map(function (r) { return { p: r[0] + "," + r[1] + "," + r[2], m: r[3] }; }) };
}

// 资源入口：所有条目都返回同一条公共测试流，方便反复验证。
function loadResource(params) {
  return [
    {
      name: "公共测试流",
      url: DEMO_URL,
      description: "Apple 示例 HLS，1080p",
      playerType: "system"
    }
  ];
}

var SRT_ZH = [
  "1", "00:00:00,500 --> 00:00:04,000", "字幕轨道已经加载。", "",
  "2", "00:00:04,200 --> 00:00:08,000", "右上角的「字幕」按钮可以切换轨道。", "",
  "3", "00:00:08,200 --> 00:00:12,000", "现在是第一条字幕：简体中文。", "",
  "4", "00:00:12,200 --> 00:00:16,000", "再点一次会切到 English。", "",
  "5", "00:00:16,200 --> 00:00:20,000", "第三次点击会关闭字幕。", "",
  "6", "00:00:20,200 --> 00:00:25,000", "长一点的句子用来检查自动换行，字幕最多显示三行，超过会换行而不是溢出画面。", "",
  "7", "00:00:25,200 --> 00:00:30,000", "带 <i>斜体</i> 与 &amp; 实体的行。", "",
  "8", "00:00:30,200 --> 00:00:36,000", "字幕位置在画面下方，避开系统进度条。", "",
  "9", "00:00:36,200 --> 00:00:42,000", "拖动进度条时字幕应该立刻跟着变。", "",
  "10", "00:00:42,200 --> 00:00:48,000", "暂停时字幕保持不动。", "",
  "11", "00:00:48,200 --> 00:00:54,000", "如果看到这段，说明时间轴对齐正确。", "",
  "12", "00:00:54,200 --> 00:01:02,000", "最后一条：字幕检查完毕。", ""
].join("\n");

var SRT_EN = [
  "1", "00:00:00,500 --> 00:00:04,000", "Subtitle track loaded.", "",
  "2", "00:00:04,200 --> 00:00:08,000", "Tap the Subtitle button to switch tracks.", "",
  "3", "00:00:08,200 --> 00:00:12,000", "This is track two: English.", "",
  "4", "00:00:12,200 --> 00:00:16,000", "Tap again to turn subtitles off.", "",
  "5", "00:00:16,200 --> 00:00:20,000", "Third tap cycles back to Chinese.", "",
  "6", "00:00:20,200 --> 00:00:25,000", "A longer line to check wrapping. Up to three lines are shown.", "",
  "7", "00:00:25,200 --> 00:00:30,000", "Entities &amp; tags are stripped.", "",
  "8", "00:00:30,200 --> 00:00:36,000", "Positioned above the system controls.", "",
  "9", "00:00:36,200 --> 00:00:42,000", "Seeking should update immediately.", "",
  "10", "00:00:42,200 --> 00:00:48,000", "Paused subtitles stay put.", "",
  "11", "00:00:48,200 --> 00:00:54,000", "Timeline looks aligned.", "",
  "12", "00:00:54,200 --> 00:01:02,000", "End of the English check.", ""
].join("\n");
