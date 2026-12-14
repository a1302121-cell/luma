/* 映屿 0.1.0 · 原片元数据与试播选集。片长是原片时长，离线仅含节选。 */
const films=[
 ['spring','春之序曲','Spring',2019,'奇幻 冒险','07:44',62,66,'牧羊女孩与小狗趁着晨雾走进深谷。要让冰封的山峦再度苏醒，她得先唤醒沉睡的古老精灵。','spring'],
 ['sing','奇点','Singularity',2026,'科幻 奇幻','06:31',64,67,'冰雪家园被神秘的天象吞没，一只小生灵踏上旅途，在星尘与发光的族群之间寻找新的归宿。','singularity'],
 ['sprite','精灵惊魂','Sprite Fright',2021,'喜剧 惊悚','10:30',65,68,'一群年轻人闯进偏远的森林，在蘑菇丛里遇见了小精灵。这场露营，和他们原本的计划有点不一样。','sprite-fright'],
 ['charge','最后的电量','Charge',2022,'科幻 动作','04:23',62,71,'能源紧缺的未来，一位父亲独自潜入机器人看守的工厂，试图为生病的女儿找到救命的电源。','charge'],
 ['wing','飞行计划','Wing It!',2023,'喜剧 冒险','03:58',49,54,'一位一丝不苟的工程师，遇上一位渴望飞行的冒失搭档。两人还没准备好，飞船已经离地了。','wing-it'],
 ['coffee','咖啡快跑','Coffee Run',2020,'喜剧 日常','03:05',68,69,'一杯咖啡唤醒了记忆。她跑过熟悉的街角、地铁和咖啡馆，回望一段已经结束的关系。','coffee-run'],
 ['hero','英雄','Hero',2018,'动作 奇幻','03:57',51,56,'一座危机四伏的小镇，一个并不起眼的身影。手绘笔触中的追逐与抉择，让英雄有了另一种模样。','hero'],
 ['cosmos','宇宙洗衣店','Cosmos Laundromat',2015,'奇幻 冒险','12:11',89,89,'在一座荒凉的小岛上，绵羊弗兰克遇见了神秘的推销员。他得到一次机会，可以用不同的身份重新体验世界。','cosmos-laundromat']
].map(([id,title,en,year,types,duration,pos,thumb,intro,slug])=>({id,title,en,year,types:types.split(' '),duration,pos,thumb,intro,slug}));
const byId=Object.fromEntries(films.map(f=>[f.id,f]));
const collections=[['星际漫游','sing charge cosmos'],['轻松一刻','coffee wing sprite'],['林间奇遇','spring sprite cosmos'],['热血行动','hero charge wing']].map(([name,items])=>({name,ids:items.split(' ')}));
const featured=['spring','charge','sprite','sing'];
const order=['sing','sprite','wing','charge','coffee','hero','cosmos','spring'];
