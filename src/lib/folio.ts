import type { Post } from './community'
import sakura from '../art/sakura.svg'
import beacon from '../art/beacon.svg'
import fireflies from '../art/fireflies.svg'
import snow from '../art/snow.svg'
import whale from '../art/whale.svg'
import mail from '../art/mail.svg'

type Illustration = Post & { art: string; collection: string; intro: string }

function scene(collection: string, art: string, name: string, intro: string, details: string[], avoid: string): Illustration {
  const tags = [...details, 'no humans', 'wide composition', 'hand-painted anime background', 'delicate cel shading']
    .map((en, index) => ({ en, weight: index === 0 ? 1.15 : 1 }))
  return {
    collection, art, name, intro, tags, nickname: '千夏编辑部', category: 'SAFE',
    negative: `${avoid}, photorealistic, low resolution, blurry subject, text, signature, watermark, logo, border`,
  }
}

export const folio: Illustration[] = [
  scene('海岸来信', sakura, '樱花海岸线', '列车拐出弯道，车窗里一半是春天，一半是海。', [
    'red and cream vintage Japanese electric train', 'coastal railway', 'three-quarter front view on the right',
    'sunlit cherry blossoms framing the corners', 'windblown pink petals', 'diagonal rails', 'overhead wires',
    'turquoise bay', 'tiny white sailboats', 'glittering waves', 'layered blue headlands', 'towering cumulus clouds',
    'spring morning', 'bright rim light on the carriage', 'crisp linework',
  ], 'derailed train, warped windows, missing rails, duplicate locomotives, crowded station, motion blur'),
  scene('海岸来信', beacon, '灯塔收集落日', '最后一缕日光落进塔顶，替归港的船照亮礁石。', [
    'striped lighthouse on a rocky cape', 'glowing beacon', 'small keeper cottage', 'wildflowers in silhouette',
    'low sun touching the horizon on the left', 'golden path of light across calm water', 'distant islands',
    'seagulls in flight', 'long coral clouds', 'amber to plum sky gradient', 'warm backlighting', 'deep violet shadows',
  ], 'multiple suns, duplicate towers, leaning buildings, tilted horizon, washed out colors, blown highlights'),
  scene('山间岁时', fireflies, '萤火参道', '石阶尽头的鸟居还亮着，萤火一盏盏浮出草丛。', [
    'vermilion torii gates receding into a cedar forest', 'sacred straw rope', 'white paper streamers',
    'mossy stone staircase', 'symmetrical one-point perspective', 'pairs of amber stone lanterns',
    'fireflies glimmering in the foreground', 'sunbeams through the canopy', 'emerald leaves', 'teal shadows',
    'luminous forest mist', 'quiet summer evening',
  ], 'broken crossbeams, floating gates, warped steps, city street, harsh flash, excessive bloom'),
  scene('山间岁时', snow, '初雪亮灯时', '第一场雪盖住山路，木屋的灯光在雪地上铺出一条小径。', [
    'snowbound timber chalet with amber windows', 'light spilling onto fresh snow', 'smoke curling from chimney',
    'winding path between wooden fences', 'distant mountain village', 'snow laden fir trees', 'jagged alpine peaks',
    'last pink light on the summits', 'blue hour', 'periwinkle shadows', 'soft falling snow', 'warm and cool contrast',
  ], 'crooked roof, distorted windows, tropical plants, blizzard, whiteout, gray monochrome, muddy shadows'),
  scene('天外航路', whale, '月鲸与星尘', '鲸尾轻轻一摆，星尘便落满了山谷。', [
    'one enormous flying humpback whale', 'full body side view facing left', 'sweeping pectoral fin', 'raised tail flukes',
    'constellations glowing on indigo skin', 'cyan rim light', 'luminous full moon behind the whale',
    'shooting stars', 'billowing lilac clouds', 'pine silhouettes along the valley', 'midnight sky', 'dreamlike scale',
  ], 'underwater, ocean surface, extra fins, duplicate tails, cropped whale, multiple moons, dense star noise'),
  scene('天外航路', mail, '云上邮航', '清晨的邮航气球越过云海，把第一封信送往天边。', [
    'scarlet and cream hot air balloon', 'gold wing emblem', 'suspended wicker mail basket', 'fluttering pennants',
    'smaller balloons far in the distance', 'above a sea of clouds', 'low angle view', 'soaring birds',
    'sunrise over peach cloud towers', 'clear cerulean sky', 'translucent fabric glowing in sunlight', 'airy pastel palette',
  ], 'party balloons, disconnected baskets, tangled ropes, deflated balloon, cropped envelope, gloomy storm clouds'),
]
