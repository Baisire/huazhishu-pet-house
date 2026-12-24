// 素材加载：统一入口，全部加载完成后才启动游戏
// 所有图片放在 test/assets/images/，文件名即素材 id
window.HZ = window.HZ || {};

HZ.Assets = (function () {
  const MANIFEST = {
    bg: 'bg-room-v2.png',
    fence: 'fg-fence-v2.png',
    wheel: 'wheel.png',
    wheelF2: 'wheel-f2.png',
    wheelBack: 'wheel-back.png',
    wheelFront: 'wheel-front.png',
    bottle: 'bottle.png',
    bottleLow: 'bottle-low.png',
    bowl: 'bowl.png',
    bowlEmpty: 'bowl-empty.png',
    hideout: 'hideout.png',
    hideoutBack: 'hideout-back.png',
    hideoutFront: 'hideout-front.png',
    balls: 'balls.png',
    mouse: 'mouse.png',
    rat_default_idle_0: 'rat_default_idle_00.png',
    rat_default_idle_1: 'rat_default_idle_01.png',
    rat_default_walk_0: 'rat_default_walk_00.png',
    rat_default_walk_1: 'rat_default_walk_01.png',
    rat_default_walk_2: 'rat_default_walk_02.png',
    rat_default_walk_3: 'rat_default_walk_03.png',
    rat_default_eat_0: 'rat_default_eat_00.png',
    rat_default_eat_1: 'rat_default_eat_01.png',
    rat_default_drink_0: 'rat_default_drink_00.png',
    rat_default_drink_1: 'rat_default_drink_01.png',
    rat_default_pet_0: 'rat_default_pet_00.png',
    rat_default_pet_1: 'rat_default_pet_01.png',
    rat_cream_idle_0: 'rat_cream_idle_00.png',
    rat_cream_idle_1: 'rat_cream_idle_01.png',
    rat_cream_walk_0: 'rat_cream_walk_00.png',
    rat_cream_walk_1: 'rat_cream_walk_01.png',
    rat_cream_walk_2: 'rat_cream_walk_02.png',
    rat_cream_walk_3: 'rat_cream_walk_03.png',
    rat_cream_eat_0: 'rat_cream_eat_00.png',
    rat_cream_eat_1: 'rat_cream_eat_01.png',
    rat_cream_drink_0: 'rat_cream_drink_00.png',
    rat_cream_drink_1: 'rat_cream_drink_01.png',
    rat_cream_pet_0: 'rat_cream_pet_00.png',
    rat_cream_pet_1: 'rat_cream_pet_01.png'
  };

  const images = {};
  let ready = false;

  function load(cb) {
    const keys = Object.keys(MANIFEST);
    let left = keys.length;

    keys.forEach(function (k) {
      const img = new Image();
      img.src = 'assets/images/' + MANIFEST[k];
      img.onload = done;
      img.onerror = function () {
        console.warn('素材加载失败：' + MANIFEST[k]);
        done();
      };
      images[k] = img;

      function done() {
        left -= 1;
        if (left === 0) {
          ready = true;
          cb();
        }
      }
    });
  }

  function get(k) {
    return images[k];
  }

  function isReady() {
    return ready;
  }

  return { load: load, get: get, isReady: isReady };
})();
