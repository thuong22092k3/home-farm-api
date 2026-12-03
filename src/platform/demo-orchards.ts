const farmerId = 'user-farmer';

export const demoOrchards = [
  {
    id: 'farm-demo-tiengiang',
    name: 'Vườn Cái Bè',
    region: 'Tiền Giang',
    plots: [
      {
        id: 'plot-demo-mango',
        cropType: 'Xoài cát Hòa Lộc',
        price: 2800000,
        expectedHarvestAt: '2027-04-20',
      },
      {
        id: 'plot-demo-pomelo',
        cropType: 'Bưởi da xanh',
        price: 3200000,
        expectedHarvestAt: '2027-06-10',
      },
    ],
  },
  {
    id: 'farm-demo-bentre',
    name: 'Vườn Mỏ Cày',
    region: 'Bến Tre',
    plots: [
      {
        id: 'plot-demo-coconut',
        cropType: 'Dừa xiêm xanh',
        price: 1900000,
        expectedHarvestAt: '2027-05-15',
      },
      {
        id: 'plot-demo-rambutan',
        cropType: 'Chôm chôm nhãn',
        price: 2400000,
        expectedHarvestAt: '2027-06-25',
      },
    ],
  },
  {
    id: 'farm-demo-bacgiang',
    name: 'Vườn Lục Ngạn',
    region: 'Bắc Giang',
    plots: [
      {
        id: 'plot-demo-lychee',
        cropType: 'Vải thiều',
        price: 2600000,
        expectedHarvestAt: '2027-06-15',
      },
      {
        id: 'plot-demo-longan',
        cropType: 'Nhãn lồng',
        price: 2300000,
        expectedHarvestAt: '2027-08-10',
      },
    ],
  },
  {
    id: 'farm-demo-sonla',
    name: 'Vườn Mộc Châu',
    region: 'Sơn La',
    plots: [
      {
        id: 'plot-demo-plum',
        cropType: 'Mận hậu',
        price: 2500000,
        expectedHarvestAt: '2027-05-25',
      },
      {
        id: 'plot-demo-avocado',
        cropType: 'Bơ sáp',
        price: 2900000,
        expectedHarvestAt: '2027-07-10',
      },
    ],
  },
];

export const demoFarms = demoOrchards.map(({ id, name, region }) => ({
  id,
  name,
  region,
  farmerId,
  certifications: [],
}));

export const demoPlots = demoOrchards.flatMap(({ id: farmId, plots }) =>
  plots.map((plot) => ({
    ...plot,
    imageUrls: [
      [
        '/images/orchards/mekong-garden.webp',
        '/images/orchards/northern-garden.webp',
      ][
        Number(farmId === 'farm-demo-bacgiang' || farmId === 'farm-demo-sonla')
      ],
      '/images/orchards/' + plot.id.replace('plot-demo-', '') + '.webp',
    ],
    farmId,
    season: 'Mùa vụ 2027',
    status: 'AVAILABLE',
  })),
);
