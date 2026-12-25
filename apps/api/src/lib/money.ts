export interface HotelTaxConfig {
  taxEnabled: boolean;
  taxLabel: string | null;
  taxRateBps: number | null;
  taxInclusive: boolean;
}

export interface MoneyBreakdown {
  totalBeforeTaxPaise: number;
  taxPaise: number;
  totalAmountPaise: number;
  taxConfigured: boolean;
  taxLabel: string | null;
  taxInclusive: boolean;
}

export function paiseToRupees(paise: number): number {
  return Number((paise / 100).toFixed(2));
}

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees) || rupees < 0) {
    throw new Error('Monetary amount must be a non-negative finite number');
  }
  return Math.round(rupees * 100);
}

export function calculateStayTotals(
  ratePerNightPaise: number,
  nights: number,
  roomsCount: number,
  tax: HotelTaxConfig,
): MoneyBreakdown {
  const roomSubtotalPaise = ratePerNightPaise * nights * roomsCount;

  if (!tax.taxEnabled || tax.taxRateBps === null || tax.taxRateBps <= 0) {
    return {
      totalBeforeTaxPaise: roomSubtotalPaise,
      taxPaise: 0,
      totalAmountPaise: roomSubtotalPaise,
      taxConfigured: false,
      taxLabel: null,
      taxInclusive: false,
    };
  }

  if (tax.taxInclusive) {
    const totalBeforeTaxPaise = Math.round((roomSubtotalPaise * 10000) / (10000 + tax.taxRateBps));
    const taxPaise = roomSubtotalPaise - totalBeforeTaxPaise;
    return {
      totalBeforeTaxPaise,
      taxPaise,
      totalAmountPaise: roomSubtotalPaise,
      taxConfigured: true,
      taxLabel: tax.taxLabel ?? 'Tax',
      taxInclusive: true,
    };
  }

  const taxPaise = Math.round((roomSubtotalPaise * tax.taxRateBps) / 10000);
  return {
    totalBeforeTaxPaise: roomSubtotalPaise,
    taxPaise,
    totalAmountPaise: roomSubtotalPaise + taxPaise,
    taxConfigured: true,
    taxLabel: tax.taxLabel ?? 'Tax',
    taxInclusive: false,
  };
}
