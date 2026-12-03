export const actors = {
  lin: { id: 'lin', name: '林岚', role: 'operator' },
  chen: { id: 'chen', name: '陈一', role: 'operator' },
  admin: { id: 'admin', name: '许宁', role: 'admin' },
};

export const skills = [
  { id: 'creator-match', name: '达人匹配', description: '给产品找 KOC、达人、真实使用内容和投放人选。', instructions: '先检索品牌证据，再查询达人近期作品。根据任务限制排序，为每位候选提供作品依据。输出推荐账号、卖点、人设与体裁。', ranking: 'engagement', tools: ['brand_search', 'find_creators'] },
  { id: 'sentiment', name: '品牌舆情', description: '查询品牌反馈、小红书舆情、口碑与热点事件，输出带依据的摘要。', instructions: '查品牌资料，再按当前数据快照总结舆情。区分反馈与事实，保留来源。', ranking: 'engagement', tools: ['brand_search', 'summarize_sentiment'] },
];

export const documents = [
  { id: 'A-01', product: 'daily', title: '产品规格 · 现行版', version: 2, active: true, tags: ['规格', '包装'], text: '演示品牌 A 常备款采用独立小袋包装，适合外出携带。可展示拆袋、收纳与携带方式。', source: '产品规格说明 / 第 2 节' },
  { id: 'A-02', product: 'daily', title: '品牌表达规范', version: 3, active: true, tags: ['通勤', '调性'], text: '内容以家庭日常记录与实际使用体验为主。避免无来源的功效、对比与促销表述。', source: '品牌规范 / 第 1 节' },
  { id: 'A-03', product: 'daily', title: '达人合作简报', version: 1, active: true, tags: ['候选', '作品'], text: '匹配亲子出游或家庭收纳创作者，优先核对公开作品与实际拍摄内容。', source: '合作简报 / 第 3 节' },
  { id: 'A-04', product: 'daily', title: '售后与反馈摘要', version: 1, active: true, tags: ['反馈', '舆情'], text: '样例反馈集中在包装辨认与收纳便利性；个别评论询问袋装与罐装的区别。', source: '样例反馈快照 / 第 1 节' },
  { id: 'A-00', product: 'daily', title: '产品规格 · 历史版', version: 1, active: false, tags: ['通勤', '包装'], text: '旧档案记录通勤组合为单罐，附历史促销说明。', source: '历史档案 / 第 2 节' },
  { id: 'B-01', product: 'family', title: '家庭款规格', version: 1, active: true, tags: ['通勤', '包装'], text: '家庭款使用大罐。旧款通勤组合属于其他产品规格。', source: '家庭款说明 / 第 2 节' },
];

export const creators = [
  { id: 'koc-xiaoman', name: '小满的周末', format: '亲子出游清单', engagement: 84, evidence: 'POST-013｜独立小袋的周末出行实拍', handsOn: true },
  { id: 'koc-yuandao', name: '远岛的收纳簿', format: '家庭收纳分享', engagement: 73, evidence: 'POST-019｜记录收纳和取用的过程', handsOn: true },
  { id: 'koc-haowu', name: '好物放映室', format: '新品盘点', engagement: 96, evidence: 'POST-027｜展示外包装的新品合集', handsOn: false },
];

export const sentiment = [
  { id: 'NOTE-03', text: '样例评论询问两款包装是否容易区分。', category: '包装辨认' },
  { id: 'NOTE-08', text: '样例评论认为独立包装便于分类放入出行包。', category: '收纳' },
];
