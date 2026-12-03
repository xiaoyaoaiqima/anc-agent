import { documents } from './seed.js';

const concepts = [
  ['通勤', '出门', '外出', '携带', '随身', '出行', '出游', '小袋', '小包'],
  ['家庭', '亲子', '儿童', '孩子'],
  ['实拍', '实测', '作品', '实际使用', '使用体验'],
  ['包装', '拆袋', '罐装', '规格', '袋装', '收纳'],
  ['舆情', '口碑', '评论', '反馈', '售后'],
  ['调性', '规范', '功效', '促销', '表达'],
];

function vector(text) {
  return concepts.map(words => words.filter(word => text.includes(word)).length);
}

function cosine(first, second) {
  const norm = first.reduce((sum, n) => sum + n * n, 0) * second.reduce((sum, n) => sum + n * n, 0);
  return norm ? first.reduce((sum, n, i) => sum + n * second[i], 0) / Math.sqrt(norm) : 0;
}

export function searchBrand(query, product = 'daily') {
  const words = [...new Set(concepts.flat().filter(word => query.includes(word)))];
  const queryVector = vector(query);
  const hits = documents.filter(doc => doc.product === product && doc.active).map(doc => {
    const body = [doc.title, doc.text, ...doc.tags].join(' ');
    const keyword = words.filter(word => body.includes(word)).length;
    const tag = words.filter(word => doc.tags.includes(word)).length;
    const semantic = cosine(queryVector, vector(body));
    return { ...doc, score: tag * 2 + keyword + semantic, channels: [
      ...(tag ? ['标签'] : []), ...(keyword ? ['关键词'] : []), ...(semantic ? ['概念向量'] : []),
    ] };
  });
  return hits.filter(doc => doc.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 4);
}
