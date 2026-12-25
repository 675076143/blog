// Keep the newest dated posts first; preserve sidebar order for equal dates.
export function postEntries(groups, details = {}) {
  return groups.flatMap(group => group.items.map(post => ({
    ...post,
    category: group.text,
    date: details[post.link]?.date || '',
  }))).sort((a, b) => {
    const time = post => {
      const timestamp = Date.parse(post.date)
      return Number.isFinite(timestamp) ? timestamp : -Infinity
    }
    const left = time(a), right = time(b)
    return left === right ? 0 : left < right ? 1 : -1
  })
}
