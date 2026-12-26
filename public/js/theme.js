// Loaded before the first paint so the page never flashes the wrong theme.
// Light unless this visitor has chosen dark with the theme button.
try {
  document.documentElement.dataset.theme = localStorage.getItem('rs_theme') === 'dark' ? 'dark' : 'light';
} catch {
  document.documentElement.dataset.theme = 'light';
}
