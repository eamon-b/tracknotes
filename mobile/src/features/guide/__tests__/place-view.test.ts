import { createPlaceView } from '../place-view';

const around = { startKm: 20, endKm: 30 };

describe('createPlaceView', () => {
  it('holds nothing until a place is shown', () => {
    const view = createPlaceView();
    view.settle(around);
    expect(view.holds(around)).toBe(false);
  });

  it('holds the place on the way there, and at rest until the stretch changes', () => {
    const view = createPlaceView();
    view.show();
    expect(view.holds({ startKm: 0, endKm: 100 })).toBe(true);
    view.settle(around);
    expect(view.holds({ startKm: 20.1, endKm: 30.1 })).toBe(true);
    // Moved elsewhere by the hiker, and back again undoes it.
    view.move();
    view.settle({ startKm: 40, endKm: 50 });
    expect(view.holds({ startKm: 40, endKm: 50 })).toBe(false);
    expect(view.holds(around)).toBe(true);
  });

  it('takes no earlier move, reported late, for its rest', () => {
    const view = createPlaceView();
    view.show();
    view.settle({ startKm: 0, endKm: 100 });
    view.settle(around);
    expect(view.holds(around)).toBe(true);
    expect(view.holds({ startKm: 0, endKm: 100 })).toBe(false);
  });

  it('holds a place with no trail in view', () => {
    const view = createPlaceView();
    view.show();
    view.settle(null);
    expect(view.holds(null)).toBe(true);
    expect(view.holds(around)).toBe(false);
  });

  it('lets go when moved before it came to rest', () => {
    const view = createPlaceView();
    view.show();
    view.move();
    view.settle(around);
    expect(view.holds(around)).toBe(false);
  });
});
