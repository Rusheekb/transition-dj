/** How to scroll somewhere: at once for people who have asked their device for less motion. */
export const glide = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
