<script lang="ts" module>
  /** Drawn as lines on a square of 24. */
  const PATHS = {
    // Tools
    select: 'M5 3l14 8-6 2-2.5 6z',
    draw: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
    measure: 'M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l3 3M13 6l2 2',
    ping: 'M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9.2 9.2 0 0 0 0 13M18.5 5.5a9.2 9.2 0 0 1 0 13',
    wall: 'M3 5h18v14H3zM3 9.7h18M3 14.3h18M9 5v4.7M15 9.7v4.6M9 14.3V19',
    terrain: 'M3 19h18M4 19l3-6 4-1 3 7M12.5 14.5L15 9l3 1 3 9M6 8l1-2M11 7V5',
    elevation: 'M2 20L9 7l4 7 2.5-4L22 20zM18 3v5M15.5 5.5L18 3l2.5 2.5',
    erase: 'M8 20l-5-5L13 5l7 7-8 8zM8 10l7 7M8 20h13',
    token: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6.5 18.5c1-2.300 3-3.500 5.500-3.500s4.500 1.200 5.500 3.500',
    object: 'M3 11V9a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v2M3 11h18v8H3zM10 11v3h4v-3',
    light: 'M9 18h6M10 21h4M9 18c0-3-3-4-3-8.500a6 6 0 0 1 12 0c0 4.500-3 5.500-3 8.500',
    note: 'M4 4h16v11l-5 5H4zM15 20v-5h5M8 9h8M8 13h4',
    // The camera
    fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
    directed: 'M3 7h12v10H3zM15 11l6-3.500v9L15 13z',
    fog: 'M7 13a4 4 0 0 1-.5-8 5.500 5.500 0 0 1 10.500 1 3.500 3.500 0 0 1 0 7zM3 17h12M18.500 17H21M6 21h3M12.500 21H19',
    // Panels
    selection: 'M8 4H4v4M16 4h4v4M20 16v4h-4M8 20H4v-4M12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM8 16.500c.5-2 2-3 4-3s3.500 1 4 3',
    initiative: 'M10 6h11M10 12h11M10 18h11M4 4.500L5.500 4v4M4 11.500c0-2 3-2 3 0 0 1-3 1.500-3 3h3M4 17h3l-1.500 1.500c2 0 2 2.500 0 2.500H4',
    scene: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14',
    campaign: 'M12 6C10 4.500 7 4 3 4v14c4 0 7 .5 9 2 2-1.500 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14',
    people: 'M9 5a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7zM2.500 20c.5-3.500 3-5 6.500-5s6 1.500 6.500 5M16 5.300a3.500 3.500 0 0 1 0 6.400M18 15.500c2 .7 3.200 2.200 3.500 4.500',
    prefabs: 'M8 8h12v12H8zM16 8V4H4v12h4M14 11v6M11 14h6',
    // Options of the tools
    fading: 'M3 15c3-7 5-7 7-2M13 16.500c1 .8 2 .5 3-.8M18.500 12.500l.8-1.500M21 7.500l.2-.5',
    permanent: 'M3 15c3-7 5-7 8 0s6 4 10-7',
    line: 'M5 19L19 5M3 17l4 4M17 3l4 4',
    circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 12h8',
    square: 'M5 5h14v14H5z',
    cone: 'M4 12L18 4c3 5 3 11 0 16z',
    door: 'M6 21V3h12v18M3 21h18M14.500 12v1',
    window: 'M5 3h14v18H5zM12 3v18M5 12h14',
    snap: 'M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4zM5 8h4M15 8h4',
    normal: 'M3 17h18',
    difficult: 'M3 17l4.500-6 4.500 6 4.500-6 4.500 6',
    greater: 'M3 12l4.500-6 4.500 6 4.500-6 4.500 6M3 20l4.500-6 4.500 6 4.500-6 4.500 6',
    brush: 'M20 4c-5 2-9 6-10.500 9l2 2C15 13.500 18 9 20 4zM9.500 13C6 13 7 18 3 19c3 2 9 1 8.500-4',
    area: 'M4 4h3M10.500 4h3M17 4h3v3M20 10.500v3M20 17v3h-3M13.500 20h-3M7 20H4v-3M4 13.500v-3M4 7V4M9 9h6v6H9z',
    // Tokens
    health: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z',
    shield: 'M12 3l8 3v6c0 5-3.500 7.500-8 9-4.500-1.500-8-4-8-9V6z',
    speed: 'M7 2.500c-3 0-4.300 3-3.800 6l.8 3.500h4.500l1-3.500c.6-3-.2-6-2.500-6zM4.300 15h4v1a2 2 0 0 1-4 0zM17 6.500c-2.300 0-3.100 3-2.500 6l1 3.500H20l.8-3.500c.5-3-.8-6-3.800-6zM15.700 19h4v1a2 2 0 0 1-4 0z',
    shown: 'M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    hidden: 'M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 3l16 18',
    torch: 'M7 4h10l-2 5H9zM10 9l.7 12h2.600L14 9',
    torchLit: 'M7.500 12.500h9L15 16H9zM10.300 16l.5 6h2.400l.5-6M9 12.500C5.800 10.800 5.300 8 6.800 5.500c.4 1.200 1 1.800 1.900 2C8.500 4.800 10 2.700 12.700 1.500c-.2 2.500 1 3.600 2.200 5 .6-.5.9-1.100.9-2 2.600 3 2.200 6.500-.8 8',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
    close: 'M6 6l12 12M18 6L6 18',
  };
  export type IconName = keyof typeof PATHS;
</script>

<script lang="ts">
  let { name, size = 20 }: { name: IconName; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>

<style>
  svg { display: block; flex: none; }
</style>
