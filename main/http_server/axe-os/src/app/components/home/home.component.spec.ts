import 'chartjs-adapter-moment';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { HomeComponent } from './home.component';
import { provideHttpClient } from '@angular/common/http';
import { provideToastr } from 'ngx-toastr';
import { ReactiveFormsModule, FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Title } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { MessageModule } from 'primeng/message';
import { DropdownModule } from 'primeng/dropdown';
import { ChartModule } from 'primeng/chart';
import { ProgressBarModule } from 'primeng/progressbar';
import { TooltipModule } from 'primeng/tooltip';

import { HashSuffixPipe } from 'src/app/pipes/hash-suffix.pipe';
import { DiffSuffixPipe } from 'src/app/pipes/diff-suffix.pipe';
import { DateAgoPipe } from 'src/app/pipes/date-ago.pipe';
import { AddressPipe } from 'src/app/pipes/address.pipe';
import { SatsPipe } from 'src/app/pipes/sats.pipe';
import { ByteSuffixPipe } from 'src/app/pipes/byte-suffix.pipe';

import { TooltipTextIconComponent } from 'src/app/components/tooltip-text-icon/tooltip-text-icon.component';
import { TooltipIconComponent } from 'src/app/components/tooltip-icon/tooltip-icon.component';
import { ConfettiComponent } from 'src/app/components/confetti/confetti.component';
import { SnowflakesComponent } from 'src/app/components/snowflakes/snowflakes.component';

import { SystemApiService } from 'src/app/services/system.service';
import { ThemeService } from 'src/app/services/theme.service';
import { QuicklinkService } from 'src/app/services/quicklink.service';
import { LoadingService } from 'src/app/services/loading.service';
import { ShareRejectionExplanationService } from 'src/app/services/share-rejection-explanation.service';
import { LocalStorageService } from 'src/app/local-storage.service';
import { DashboardEditService } from 'src/app/services/dashboard-edit.service';
import { LayoutService } from 'src/app/layout/service/app.layout.service';

describe('HomeComponent', () => {
  let component: HomeComponent;
  let fixture: ComponentFixture<HomeComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [
        HomeComponent,
        TooltipTextIconComponent,
        TooltipIconComponent,
        ConfettiComponent,
        SnowflakesComponent,
        HashSuffixPipe,
        DiffSuffixPipe,
        DateAgoPipe,
        AddressPipe,
        SatsPipe,
        ByteSuffixPipe
      ],
      imports: [
        ReactiveFormsModule,
        FormsModule,
        NoopAnimationsModule,
        MessageModule,
        DropdownModule,
        ChartModule,
        ProgressBarModule,
        TooltipModule
      ],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideToastr(),
        SystemApiService,
        ThemeService,
        QuicklinkService,
        Title,
        LoadingService,
        ShareRejectionExplanationService,
        LocalStorageService,
        DashboardEditService,
        LayoutService
      ]
    });
    fixture = TestBed.createComponent(HomeComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('stale data and visibility state', () => {
    it('should set stale data error when visible and last message is old', () => {
      spyOnProperty(document, 'visibilityState', 'get').and.returnValue('visible');

      component['lastMessageTime'] = Date.now() - 10000;
      component.systemInfoError$.next({ duration: 0, startTime: null });

      component['checkStaleData']();

      expect(component.systemInfoError$.value.duration).toBe(10);
    });

    it('should NOT set stale data error when hidden and last message is old', () => {
      spyOnProperty(document, 'visibilityState', 'get').and.returnValue('hidden');

      component['lastMessageTime'] = Date.now() - 10000;
      component.systemInfoError$.next({ duration: 0, startTime: null });

      component['checkStaleData']();

      expect(component.systemInfoError$.value.duration).toBe(0);
    });

    it('should reset lastMessageTime and clear stale error when transitioning to visible', () => {
      spyOnProperty(document, 'visibilityState', 'get').and.returnValue('visible');

      const initialTime = Date.now() - 10000;
      component['lastMessageTime'] = initialTime;
      component.systemInfoError$.next({ duration: 10, startTime: initialTime });

      component.onVisibilityChange();

      expect(component.systemInfoError$.value.duration).toBe(0);
      expect(component.systemInfoError$.value.startTime).toBeNull();
      expect(component['lastMessageTime']).toBeGreaterThan(initialTime);
    });
  });

  describe('thermal throttling and target frequency messages', () => {
    const baseSystemInfo: any = {
      frequency: 500,
      actualFrequency: 500,
      targetFrequency: 550,
      coreVoltage: 1.15,
      targetVoltage: 1.15,
      throttleActive: 0,
      overheat_mode: 0,
      version: 'v2.12.0',
      axeOSVersion: 'v2.12.0',
      isUsingFallbackStratum: 0,
      coinbaseOutputs: [],
    };

    it('should add THERMAL_THROTTLE warn message without FREQUENCY_LOW when throttleActive is 1 and remove it when 0', () => {
      component.handleSystemMessages(
        { ...baseSystemInfo, frequency: 387.5, actualFrequency: 387.5, targetFrequency: 550, throttleActive: 1 },
        { duration: 0, startTime: null }
      );

      const throttleMsg = component.messages.find(m => m.type === 'THERMAL_THROTTLE');
      expect(throttleMsg).toBeDefined();
      expect(throttleMsg?.severity).toBe('warn');
      expect(throttleMsg?.text).toContain('388 / 550 MHz');
      expect(component.messages.find(m => m.type === 'FREQUENCY_LOW')).toBeUndefined();

      component.handleSystemMessages(
        { ...baseSystemInfo, frequency: 550, actualFrequency: 550, targetFrequency: 550, throttleActive: 0 },
        { duration: 0, startTime: null }
      );

      expect(component.messages.find(m => m.type === 'THERMAL_THROTTLE')).toBeUndefined();
      expect(component.messages.find(m => m.type === 'FREQUENCY_LOW')).toBeUndefined();
    });

    it('should emit FREQUENCY_LOW only when targetFrequency < 400', () => {
      component.handleSystemMessages(
        { ...baseSystemInfo, frequency: 387.5, actualFrequency: 387.5, targetFrequency: 400, throttleActive: 1 },
        { duration: 0, startTime: null }
      );

      expect(component.messages.find(m => m.type === 'FREQUENCY_LOW')).toBeUndefined();

      component.handleSystemMessages(
        { ...baseSystemInfo, frequency: 350, actualFrequency: 350, targetFrequency: 350, throttleActive: 0 },
        { duration: 0, startTime: null }
      );

      expect(component.messages.find(m => m.type === 'FREQUENCY_LOW')).toBeDefined();
    });

    it('should return expected labels from getDvfsProfileLabel', () => {
      expect(component.getDvfsProfileLabel(0)).toBe('Manual');
      expect(component.getDvfsProfileLabel(1)).toBe('Efficiency');
      expect(component.getDvfsProfileLabel(2)).toBe('Balanced');
      expect(component.getDvfsProfileLabel(3)).toBe('Performance');
      expect(component.getDvfsProfileLabel(4)).toBe('Adaptive');
    });

    it('should map pool health scores to expected severity badge classes', () => {
      expect(component.getPoolHealthBadgeClass(95)).toBe('p-badge-success');
      expect(component.getPoolHealthBadgeClass(80)).toBe('p-badge-success');
      expect(component.getPoolHealthBadgeClass(65)).toBe('p-badge-warning');
      expect(component.getPoolHealthBadgeClass(50)).toBe('p-badge-warning');
      expect(component.getPoolHealthBadgeClass(44)).toBe('p-badge-danger');
      expect(component.getPoolHealthBadgeClass(0)).toBe('p-badge-danger');
    });

    it('should NOT emit NO_MINING_REWARD for DGB solo payout and should suppress payout warnings when coinUserIsAddress is 0 or SHA256', () => {
      component.handleSystemMessages(
        {
          ...baseSystemInfo,
          coinTicker: 'DGB',
          coinDecimals: 8,
          coinUserIsAddress: 1,
          coinbaseOutputs: [
            { value: 24271173064, address: 'DJKYme7vLUcgDAJGqjXbcmqdRVWnH5xQnU', isUserOutput: true },
            { value: 245163364, address: 'dgb1qvayz6xjf6l9suwz8pldya3s8jjj4ayqk9amhse', isUserOutput: false }
          ],
          coinbaseValueTotalSatoshis: 24516336428,
          coinbaseValueUserSatoshis: 24271173064
        },
        { duration: 0, startTime: null }
      );

      expect(component.messages.find(m => m.type === 'NO_MINING_REWARD')).toBeUndefined();
      expect(component.messages.find(m => m.type === 'NOT_SOLO_MINING')).toBeUndefined();

      // Emit a NO_MINING_REWARD first, then confirm coinUserIsAddress=0 clears and suppresses it
      component.handleSystemMessages(
        {
          ...baseSystemInfo,
          coinTicker: 'BTC',
          coinUserIsAddress: 1,
          coinbaseOutputs: [{ value: 312500000, address: '1OtherAddress', isUserOutput: false }],
          coinbaseValueTotalSatoshis: 312500000,
          coinbaseValueUserSatoshis: 0
        },
        { duration: 0, startTime: null }
      );
      expect(component.messages.find(m => m.type === 'NO_MINING_REWARD')).toBeDefined();

      component.handleSystemMessages(
        {
          ...baseSystemInfo,
          coinTicker: 'SHA256',
          coinUserIsAddress: 0,
          coinbaseOutputs: [{ value: 312500000, address: '1OtherAddress', isUserOutput: false }],
          coinbaseValueTotalSatoshis: 312500000,
          coinbaseValueUserSatoshis: 0
        },
        { duration: 0, startTime: null }
      );
      expect(component.messages.find(m => m.type === 'NO_MINING_REWARD')).toBeUndefined();
      expect(component.messages.find(m => m.type === 'NOT_SOLO_MINING')).toBeUndefined();
    });

    it('should show VRM_HICCUP warning when recovered without power_fault, suppress when power_fault active, and call clearPowerFault()', () => {
      component.handleSystemMessages(
        { ...baseSystemInfo, vrmHiccupCount: 1, lastVrmHiccupStatus: 0xC861, power_fault: undefined },
        { duration: 0, startTime: null }
      );

      const hiccupMsg = component.messages.find(m => m.type === 'VRM_HICCUP');
      expect(hiccupMsg).toBeDefined();
      expect(hiccupMsg?.severity).toBe('warn');
      expect(hiccupMsg?.text).toContain('1x');
      expect(hiccupMsg?.text).toContain('0xC861');

      component.handleSystemMessages(
        { ...baseSystemInfo, vrmHiccupCount: 1, lastVrmHiccupStatus: 0xC861, power_fault: 'Power Fault (0xC861: OFF, VOUT_OV).' },
        { duration: 0, startTime: null }
      );
      expect(component.messages.find(m => m.type === 'VRM_HICCUP')).toBeUndefined();
      expect(component.messages.find(m => m.type === 'POWER_FAULT')).toBeDefined();

      const sysService = TestBed.inject(SystemApiService);
      const spy = spyOn(sysService, 'clearPowerFault').and.callThrough();
      component.clearPowerFault();
      expect(spy).toHaveBeenCalled();
    });

    it('should detect account pool mode and hide Fee/Share row when coinUserIsAddress === 0 or coinTicker === SHA256', () => {
      expect(component.isAccountPoolMode({ ...baseSystemInfo, coinUserIsAddress: 0, coinTicker: 'BTC' })).toBeTrue();
      expect(component.isAccountPoolMode({ ...baseSystemInfo, coinUserIsAddress: 1, coinTicker: 'SHA256' })).toBeTrue();
      expect(component.isAccountPoolMode({ ...baseSystemInfo, coinUserIsAddress: 1, coinTicker: 'BTC' })).toBeFalse();

      const outputs = [{ value: 312500000, address: '1PoolAddr', isUserOutput: false }];
      expect(component.shouldShowPayoutRow({ ...baseSystemInfo, coinUserIsAddress: 0, coinTicker: 'BTC', coinbaseOutputs: outputs })).toBeFalse();
      expect(component.shouldShowPayoutRow({ ...baseSystemInfo, coinUserIsAddress: 1, coinTicker: 'SHA256', coinbaseOutputs: outputs })).toBeFalse();
      expect(component.shouldShowPayoutRow({ ...baseSystemInfo, coinUserIsAddress: 1, coinTicker: 'BTC', coinbaseOutputs: outputs })).toBeTrue();
    });

    it('should render verbatim stratumUser without AddressPipe, hide Share row, and show statsFrequency=0 hint in DOM', () => {
      const accountInfo: any = {
        ...baseSystemInfo,
        stratumUser: 'mendesxx.Bitaxe',
        stratumURL: 'btc.viabtc.io',
        stratumPort: 3333,
        stratumProtocol: 'SV1',
        power: 15,
        voltage: 5,
        current: 3,
        coreVoltageActual: 1.15,
        hashRate: 500,
        hashRate_1m: 500,
        hashRate_10m: 500,
        hashRate_1h: 500,
        expectedHashrate: 500,
        errorPercentage: 0.1,
        sharesAccepted: 10,
        sharesRejected: 0,
        bestDiff: 1000,
        bestSessionDiff: 500,
        uptimeSeconds: 120,
        temp: 55,
        temp2: -1,
        vrTemp: 50,
        fanrpm: 3000,
        fan2rpm: 0,
        fanspeed: 50,
        poolDifficulty: 1024,
        responseTime: 25,
        poolHealthScore: 99,
        poolRttEwmaMs: 25,
        poolStaleRatePct: 0,
        staleSharesSuppressed: 0,
        smartFailoverCount: 0,
        statsFrequency: 0,
        coinUserIsAddress: 0,
        coinTicker: 'SHA256',
        coinbaseOutputs: [{ value: 312500000, address: '1PoolAddr', isUserOutput: false }],
        coinbaseValueTotalSatoshis: 312500000,
        coinbaseValueUserSatoshis: 0,
      };

      component.info$ = new BehaviorSubject(accountInfo);
      component.activePoolUser = 'mendesxx.Bitaxe';
      component.activePoolUserAddressPart = 'mendesxx';
      component.activePoolUserSuffixPart = '.Bitaxe';
      fixture.detectChanges();

      const rootEl: HTMLElement = fixture.nativeElement;
      const poolCardText = rootEl.querySelector('[gs-id="pool"]')?.textContent || '';
      const chartCardText = rootEl.querySelector('[gs-id="chart"]')?.textContent || '';
      expect(poolCardText).toContain('mendesxx.Bitaxe');
      expect(poolCardText).not.toContain('mend esxx');
      expect(poolCardText).not.toContain('Share');
      expect(poolCardText).not.toContain('Fee');
      expect(chartCardText).toContain('statsFrequency = 0');
    });
  });
});
