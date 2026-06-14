export default defineEventHandler((event) => {
  const query = getQuery(event);
  const id = query.id as string;
  
  if (!id) {
    return { progress: 0 };
  }
  
  return { progress: getProgress(id) };
});
