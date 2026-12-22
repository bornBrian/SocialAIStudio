import {makeProject} from '@revideo/core';
import film from './scenes/film';
import './global.css';

export const project = makeProject({
  name: 'football-film',
  scenes: [film],
  settings: {
    shared: {
      background: '#F04F7E',
      range: [0, Infinity],
      size: {x: 1920, y: 1080},
    },
    preview: {fps: 30, resolutionScale: 1},
    rendering: {
      exporter: {name: '@revideo/core/wasm'},
      fps: 30,
      resolutionScale: 1,
      colorSpace: 'srgb',
    },
  },
});

export default project;
