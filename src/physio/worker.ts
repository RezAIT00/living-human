import { Engine } from './engine';

const engine = new Engine();
self.onmessage = ({data}) => {
  for (const command of data.commands) engine.command(command);
  engine.advance(data.dt);
  const flows = Array.from(engine.inputs.wounds,([wound,w])=>({wound,mlMin:w.flow}));
  // Transfer the latest minute as packed floats. At 3600× one frame can span multiple minutes.
  const samples=Float32Array.from(engine.samples),trends=Float32Array.from(engine.slowSamples);
  self.postMessage({state:engine.state,events:engine.events,samples,trends,flows,generation:data.generation},
    {transfer:[samples.buffer,trends.buffer]});
  engine.events.length = engine.samples.length = engine.slowSamples.length = 0;
};
