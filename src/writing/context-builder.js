// Deterministic, time-isolated context assembly for chapter drafting and review.
// Hard guarantee: only committed chapters with ordinal < target.ordinal are ever loaded.
export async function buildChapterContext(store, workspace, workId, chapterId, { maxPreviousChars = 8000 } = {}) {
  const work = store.getWork(workspace, workId);
  const chapter = work.chapters.find(item => item.id === chapterId);
  if (!chapter) {
    // Delegate to store to produce the standard 404 AppError.
    await store.getChapter(workspace, workId, chapterId);
  }

  const prior = await store.committedBefore(workspace, workId, chapter.ordinal);
  const previous = prior.length ? prior.at(-1) : null;
  let previousBody = '';
  if (previous) {
    const raw = (await store.blobs.getText(previous.bodyBlobKey)) ?? '';
    previousBody = raw.length > maxPreviousChars
      ? `（前段已截断，仅保留上一章结尾 ${maxPreviousChars} 字）\n` + raw.slice(-maxPreviousChars)
      : raw;
  }

  const priorSummaries = prior.map(item => ({
    id: item.id,
    ordinal: item.ordinal,
    title: item.title,
    versionId: item.versionId,
    summary: item.summary || '（无摘要）',
    needsReview: item.needsReview,
  }));

  const dirtyChapters = prior.filter(item => item.needsReview);
  const dirtyWarning = (work.dirtyFromChapter !== null && work.dirtyFromChapter <= chapter.ordinal)
    ? `注意：前序章节已回改，第 ${dirtyChapters.map(c => c.ordinal).join('、') || work.dirtyFromChapter} 章尚未完成重审，续写时请以最新提交的前文和设定卡为准。`
    : null;

  const sections = [];
  sections.push(`# 作品：《${work.title}》`);
  if (work.bibleMd.trim()) {
    sections.push(`## 已确认设定卡（正史，不可违背）\n${work.bibleMd.trim()}`);
  }
  if (work.outlineMd.trim()) {
    sections.push(`## 作品大纲与作者硬约束（大纲中未发生事件不得当成已发生）\n${work.outlineMd.trim()}`);
  }
  if (dirtyWarning) {
    sections.push(`## 时间线变更提示\n${dirtyWarning}`);
  }
  if (priorSummaries.length) {
    const list = priorSummaries
      .map(item => `- 第 ${item.ordinal} 章《${item.title}》${item.needsReview ? ' [待重审]' : ''}：${item.summary}`)
      .join('\n');
    sections.push(`## 前序已确认章节摘要（仅第 1 至第 ${chapter.ordinal - 1} 章）\n${list}`);
  }
  if (previous && previousBody.trim()) {
    sections.push(`## 上一章正文（第 ${previous.ordinal} 章《${previous.title}》）\n${previousBody.trim()}`);
  }
  sections.push(
    `## 本章写作目标（第 ${chapter.ordinal} 章《${chapter.title}》）\n${chapter.goal.trim() || '自然承接上一章结尾推进剧情。'}`,
  );

  const prompt = sections.join('\n\n');
  const manifest = {
    workId: work.id,
    chapterId: chapter.id,
    ordinal: chapter.ordinal,
    baseCanonRevision: work.canonRevision,
    dirtyFromChapter: work.dirtyFromChapter,
    includedChapters: priorSummaries.map(({ id, ordinal, versionId }) => ({ id, ordinal, versionId })),
    previousChapterId: previous?.id ?? null,
    previousVersionId: previous?.versionId ?? null,
    totalChars: prompt.length,
  };

  return {
    work,
    chapter,
    priorSummaries,
    previousChapter: previous ? { ...previous, body: previousBody } : null,
    dirtyWarning,
    prompt,
    manifest,
  };
}
