const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const EMOJI = /\p{Emoji_Presentation}|\p{Emoji}\uFE0F|\u20E3/u;

// 按完整表情计数，避免拆开国旗、肤色和组合表情。显示样式不同的同一符号也视为原有表情。
function removeAddedEmoji(source, text) {
    if (!EMOJI.test(text)) return text;
    const remaining = new Map();
    for (const { segment } of graphemes.segment(source)) {
        if (!/\p{Emoji}/u.test(segment)) continue;
        const key = segment.replaceAll('\uFE0F', '');
        remaining.set(key, (remaining.get(key) || 0) + 1);
    }

    let result = '';
    let removed = false;
    for (const { segment } of graphemes.segment(text)) {
        if (EMOJI.test(segment)) {
            const key = segment.replaceAll('\uFE0F', '');
            const count = remaining.get(key);
            if (!count) {
                removed = true;
                continue;
            }
            remaining.set(key, count - 1);
        }
        // 只处理删除表情留下的多余空格，不统一折叠正文中的空白。
        if (removed) {
            removed = false;
            if (segment === ' ' && (result.endsWith('\n') || result.endsWith(' '))) continue;
            if (segment.endsWith('\n') && result.endsWith(' ')) result = result.slice(0, -1);
        }
        result += segment;
    }
    return result;
}

function isTranslationHeading(line) {
    const plain = line.replace(/[*_]/g, '').trim();
    return /^(?:以下[是为])?(?:简体中文|中文)?(?:翻译(?:结果)?|译文)(?:如下)?\s*[:：]$/.test(plain)
        || /^(?:here(?:'s| is) (?:the )?)?(?:simplified chinese )?translation\s*[:：]$/i.test(plain);
}

// 仅在识别说明时忽略 Markdown 和括号，普通提醒和免责声明均保留。
function isTranslationNote(line) {
    const plain = line.replace(/[*_]/g, '').trim().replace(/^[（(]\s*/, '');
    if (/^(?:译者注|译注|翻译说明|translator['’]s note)\s*[:：]/i.test(plain)) return true;
    const note = plain.replace(/^(?:(?:please )?note|请注意|注意|注|说明)\s*[:：]\s*/i, '');
    return /^(?:the (?:text above|above(?: text)?)|this(?: text)?) is (?:a |the )?translation\b/i.test(note)
        || /^(?:this|the above) translation (?:is|was|has been)\b/i.test(note)
        || /^(?:以上|上述|上文)(?:内容|文字|文本)?[为是](?:[^。！？，]{1,24}的)?(?:简体中文|中文)?(?:翻译|译文)(?:[。，）)]|$)/u.test(note)
        || /^以上(?:翻译|译文)仅供参考/.test(note);
}

export function cleanTranslation(source, content) {
    const text = removeAddedEmoji(source, content).trim();
    const lines = text.split('\n');
    const heading = isTranslationHeading(lines[0]);
    const note = isTranslationNote(lines.at(-1));
    if (!heading && !note) return text;

    // 原文可能用其他语言标注了译者注。多行译文只删多出的行，只有标题或说明时走空译文回退。
    const original = source.trim().split('\n');
    const removeHeading = heading && !isTranslationHeading(original[0]);
    const removeNote = note && !isTranslationNote(original.at(-1));
    const nonBlank = line => line.trim().length > 0;
    const count = lines.filter(nonBlank).length;
    if (count === Number(removeHeading) + Number(removeNote)) return '';

    let extra = count - original.filter(nonBlank).length;
    if (extra > 0 && removeHeading) {
        lines.shift();
        extra--;
    }
    if (extra > 0 && removeNote) lines.pop();
    return lines.join('\n').trim();
}
