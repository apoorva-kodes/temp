async function getTopStories() {
  const response = await fetch('https://hacker-news.firebaseio.com/v0/topstories.json');
  const storyIds = await response.json();
  const top5Ids = storyIds.slice(0, 5);

  const stories = await Promise.all(
    top5Ids.map(id =>
      fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`).then(res => res.json())
    )
  );

  stories.forEach(story => {
    console.log({
      title: story.title,
      points: story.score,
      comments: story.descendants || 0
    });
  });
}

getTopStories();