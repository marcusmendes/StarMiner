import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpEventType, HttpResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideToastr } from 'ngx-toastr';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { DialogModule } from 'primeng/dialog';
import { DropdownModule } from 'primeng/dropdown';
import { FileUploadModule } from 'primeng/fileupload';
import { InputGroupModule } from 'primeng/inputgroup';
import { InputTextModule } from 'primeng/inputtext';
import { ProgressBarModule } from 'primeng/progressbar';
import { RadioButtonModule } from 'primeng/radiobutton';
import { SliderModule } from 'primeng/slider';
import { TooltipModule } from 'primeng/tooltip';
import { of, throwError } from 'rxjs';
import { SystemApiService } from 'src/app/services/system.service';

import { DateAgoPipe } from 'src/app/pipes/date-ago.pipe';
import { DiffSuffixPipe } from 'src/app/pipes/diff-suffix.pipe';
import { HashSuffixPipe } from 'src/app/pipes/hash-suffix.pipe';
import { ModalComponent } from '../modal/modal.component';
import { SwarmComponent } from './swarm.component';

describe('SwarmComponent', () => {
  let component: SwarmComponent;
  let fixture: ComponentFixture<SwarmComponent>;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      declarations: [
        SwarmComponent,
        ModalComponent,
        HashSuffixPipe,
        DiffSuffixPipe,
        DateAgoPipe
      ],
      imports: [
        FormsModule,
        ReactiveFormsModule,
        NoopAnimationsModule,
        ButtonModule,
        CheckboxModule,
        DialogModule,
        DropdownModule,
        SliderModule,
        TooltipModule,
        InputTextModule,
        FileUploadModule,
        InputGroupModule,
        ProgressBarModule,
        RadioButtonModule
      ],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideToastr()]
    });
    fixture = TestBed.createComponent(SwarmComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('fleet J/TH efficiency calculation', () => {
    it('computes per-device efficiency and fleet totals.efficiency', () => {
      const dev1: any = {
        address: 'gamma-1.local',
        ipv4: '192.168.1.10',
        ASICModel: 'BM1370',
        deviceModel: 'Gamma',
        swarmColor: 'green',
        asicCount: 1,
        hashRate: 1200, // 1.2 TH/s
        power: 18.0,    // 15.0 J/TH
        bestDiff: 1000,
        sharesAccepted: 10,
        sharesRejected: 0,
        uptimeSeconds: 100,
        temp: 60,
        poolDifficulty: 1000,
        version: 'v2.12.0',
        dvfsProfile: 1,
        frequency: 550,
        actualFrequency: 550,
        coreVoltage: 1150,
        vdroopOffsetMv: 10,
        learnedMaxFreq: 612.5,
        learnedMinVcore: 1140,
      };
      const dev2: any = {
        address: 'gamma-2.local',
        ipv4: '192.168.1.11',
        ASICModel: 'BM1370',
        deviceModel: 'Gamma',
        swarmColor: 'green',
        asicCount: 1,
        hashRate: 800,  // 0.8 TH/s
        power: 16.0,    // 20.0 J/TH
        bestDiff: 2000,
        sharesAccepted: 20,
        sharesRejected: 1,
        uptimeSeconds: 200,
        temp: 62,
        poolDifficulty: 1000,
        version: 'v2.12.0',
        dvfsProfile: 2,
        frequency: 575,
        actualFrequency: 575,
        coreVoltage: 1180,
      };

      expect(component.getDeviceEfficiency(dev1)).toBeCloseTo(15.0, 2);
      expect(component.getDeviceEfficiency(dev2)).toBeCloseTo(20.0, 2);
      expect(component.getDeviceEfficiency({ hashRate: 0, power: 15 })).toBe(0);
      expect(component.getDeviceEfficiency({ hashRate: 1000, power: 15, power_fault: 'Fault' })).toBe(0);

      component.swarm = [dev1, dev2];
      component['calculateTotals']();

      expect(component.totals.hashRate).toBe(2000);
      expect(component.totals.power).toBe(34.0);
      // Fleet J/TH = 34.0 W / (2000 GH/s / 1000) = 17.0 J/TH
      expect(component.totals.efficiency).toBeCloseTo(17.0, 2);
      expect(dev1['efficiency']).toBeCloseTo(15.0, 2);
      expect(dev2['efficiency']).toBeCloseTo(20.0, 2);

      fixture.detectChanges();
      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Fleet Efficiency');
      expect(text).toContain('17.0 J/TH');
      expect(text).toContain('15.0 J/TH');
      expect(text).toContain('20.0 J/TH');
      expect(text).toContain('Efficiency');
      expect(text).toContain('Balanced');
      expect(text).toContain('(+10 mV)');
    });
  });

  describe('legacy device compatibility and DVFS helpers', () => {
    it('handles legacy devices missing DVFS, Vdroop, and watchdog fields in list and grid views', () => {
      const legacyDevice: any = {
        address: 'legacy.local',
        ipv4: '192.168.1.50',
        ASICModel: 'BM1366',
        deviceModel: 'Ultra',
        swarmColor: 'purple',
        asicCount: 1,
        hashRate: 500,
        power: 12.5,
        bestDiff: 500,
        sharesAccepted: 5,
        sharesRejected: 0,
        uptimeSeconds: 600,
        temp: 58,
        poolDifficulty: 500,
        version: 'v2.4.0',
        frequency: 485,
        coreVoltage: 1200,
      };

      expect(component.getDvfsProfileLabel(legacyDevice.dvfsProfile)).toBe('Manual');
      expect(component.getDvfsProfileLabel(1)).toBe('Efficiency');
      expect(component.getDvfsProfileLabel(2)).toBe('Balanced');
      expect(component.getDvfsProfileLabel(3)).toBe('Performance');
      expect(component.getDvfsProfileLabel(4)).toBe('Adaptive');
      expect(component.getLearnedBoundsTooltip(legacyDevice)).toBe('');
      expect(component.getLearnedBoundsTooltip({ learnedMaxFreq: 612.5, learnedMinVcore: 1145 }))
        .toBe('Learned silicon bounds (Max Freq: 612.5 MHz, Min VCore: 1145 mV)');
      expect(component.getLearnedBoundsTooltip({ adaptiveBestFreq: 587.5, adaptiveBestVcore: 1140, preWatchdogRecoveries: 2 }))
        .toBe('Learned silicon bounds (Safe Point: 587.5 MHz @ 1140 mV, Pre-WD: 2)');

      component.swarm = [legacyDevice];
      component['calculateTotals']();

      component.gridView = false;
      fixture.detectChanges();
      let text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Manual');
      expect(text).toContain('25.0 J/TH');
      expect(text).toContain('485 MHz');
      expect(text).toContain('1200 mV');
      expect(text).not.toContain('undefined');
      expect(text).not.toContain('NaN');

      component.gridView = true;
      fixture.detectChanges();
      text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Manual');
      expect(text).toContain('25.0 J/TH');
      expect(text).not.toContain('undefined');
      expect(text).not.toContain('NaN');
    });
  });

  describe('getDeviceNotification()', () => {
    it('alerts on Thermal Throttling and Watchdog Resets without false Frequency Low', () => {
      expect(component.getDeviceNotification({
        frequency: 387.5,
        targetFrequency: 550,
        throttleActive: 1,
      })).toEqual({ color: 'orange', msg: 'Thermal Throttling' });

      expect(component.getDeviceNotification({
        frequency: 387.5,
        targetFrequency: 550,
        throttleActive: 0,
        watchdogResets: 2,
      })).toEqual({ color: 'orange', msg: 'Watchdog Resets' });

      expect(component.getDeviceNotification({
        frequency: 387.5,
        targetFrequency: 550,
        throttleActive: 0,
        watchdogResets: 0,
      })).toBeUndefined();
    });

    it('uses targetFrequency ?? frequency for Frequency Low and preserves critical alert priority', () => {
      expect(component.getDeviceNotification({
        frequency: 350,
        targetFrequency: 350,
        throttleActive: 0,
      })).toEqual({ color: 'orange', msg: 'Frequency Low' });

      expect(component.getDeviceNotification({
        frequency: 350,
      })).toEqual({ color: 'orange', msg: 'Frequency Low' });

      expect(component.getDeviceNotification({
        miningPaused: true,
        throttleActive: 1,
        watchdogResets: 3,
      })).toEqual({ color: 'yellow', msg: 'Paused' });

      expect(component.getDeviceNotification({
        overheat_mode: 1,
        throttleActive: 1,
        watchdogResets: 3,
      })).toEqual({ color: 'red', msg: 'Overheated' });

      expect(component.getDeviceNotification({
        power_fault: 'VOUT_OV',
        throttleActive: 1,
        watchdogResets: 3,
      })).toEqual({ color: 'red', msg: 'Power Fault' });
    });
  });

  describe('Fleet Sync Settings & Fleet OTA', () => {
    it('resolves worker usernames in auto_hostname and preserve_suffix modes without touching hostname', () => {
      expect(component.resolveTargetWorkerUser('mendesxx.Bitaxe', 'bitaxe-102.local', 'mendesxx.old', 'auto_hostname'))
        .toBe('mendesxx.bitaxe-102');
      expect(component.resolveTargetWorkerUser('mendesxx.Bitaxe', 'bitaxe-102', 'otheracc.rig2', 'preserve_suffix'))
        .toBe('mendesxx.rig2');
      expect(component.resolveTargetWorkerUser('mendesxx.Bitaxe', 'bitaxe-102', 'plainuser', 'preserve_suffix'))
        .toBe('mendesxx');

      const sourceInfo = {
        hostname: 'bitaxe-fdd0',
        stratumProtocol: 'SV1',
        stratumURL: 'btc.viabtc.io',
        stratumPort: 3333,
        stratumUser: 'mendesxx.Bitaxe',
        fallbackStratumURL: 'btc-backup.viabtc.io',
        fallbackStratumPort: 3333,
        fallbackStratumUser: 'mendesxx.Bitaxe',
        dvfsProfile: 4,
        targetFrequency: 625,
        targetVoltage: 1180,
        overclockEnabled: 1,
        autofanspeed: 1,
        temptarget: 60,
        minFanSpeed: 25,
        manualFanSpeed: 70,
      };
      const peer: any = {
        address: 'bitaxe-102.local',
        hostname: 'bitaxe-102',
        connectionAddress: '192.168.1.102',
        stratumUser: 'mendesxx.node2',
        fallbackStratumUser: 'mendesxx.fb2',
      };

      const poolDvfsPayload = component.buildSyncPayload(
        sourceInfo,
        peer,
        { pool: true, dvfs: true, fan: false },
        'auto_hostname'
      );
      expect(poolDvfsPayload['hostname']).toBeUndefined();
      expect(poolDvfsPayload['stratumPassword']).toBeUndefined();
      expect(poolDvfsPayload['stratumUser']).toBe('mendesxx.bitaxe-102');
      expect(poolDvfsPayload['fallbackStratumUser']).toBe('mendesxx.bitaxe-102');
      expect(poolDvfsPayload['dvfsProfile']).toBe(4);
      expect(poolDvfsPayload['frequency']).toBe(625);
      expect(poolDvfsPayload['coreVoltage']).toBe(1180);
      expect(poolDvfsPayload['autofanspeed']).toBeUndefined();
    });

    it('syncs selected settings to peers sequentially and continues past a single peer failure', async () => {
      const sysService = TestBed.inject(SystemApiService);
      const updateSpy = spyOn(sysService, 'updateSystem').and.callFake((uri: string) => {
        if (uri === 'http://192.168.1.102') {
          return throwError(() => new Error('Timeout'));
        }
        return of(undefined);
      });
      spyOn(component, 'refreshList');

      component.syncSourceInfo = {
        hostname: 'bitaxe-101',
        stratumURL: 'btc.viabtc.io',
        stratumPort: 3333,
        stratumUser: 'mendesxx.Bitaxe',
        dvfsProfile: 2,
        targetFrequency: 550,
        targetVoltage: 1150,
        overclockEnabled: 0,
      };
      component.syncGroups = { pool: true, dvfs: true, fan: false };
      component.syncWorkerSuffixMode = 'preserve_suffix';
      component.syncTargets = [
        {
          device: { address: 'bitaxe-102.local', hostname: 'bitaxe-102', connectionAddress: '192.168.1.102', stratumUser: 'mendesxx.alpha', ASICModel: 'BM1370', deviceModel: 'Gamma', swarmColor: 'green', asicCount: 1 },
          label: 'bitaxe-102',
          address: '192.168.1.102',
          selected: true,
          status: 'pending',
          message: 'Ready',
        },
        {
          device: { address: 'bitaxe-103.local', hostname: 'bitaxe-103', connectionAddress: '192.168.1.103', stratumUser: 'mendesxx.beta', ASICModel: 'BM1370', deviceModel: 'Gamma', swarmColor: 'green', asicCount: 1 },
          label: 'bitaxe-103',
          address: '192.168.1.103',
          selected: true,
          status: 'pending',
          message: 'Ready',
        },
      ];

      await component.executeFleetSync();

      expect(updateSpy).toHaveBeenCalledTimes(2);
      expect(component.syncTargets[0].status).toBe('error');
      expect(component.syncTargets[1].status).toBe('done');
      const secondPayload = updateSpy.calls.argsFor(1)[1];
      expect(secondPayload['hostname']).toBeUndefined();
      expect(secondPayload['stratumUser']).toBe('mendesxx.beta');
      expect(secondPayload['frequency']).toBe(550);
    });

    it('orders Fleet OTA targets with remote peers before local host and flashes www.bin before esp-miner.bin', async () => {
      const localHost = window.location.hostname;
      const devLocal: any = { address: localHost, connectionAddress: localHost, ipv4: '192.168.1.101', ASICModel: 'BM1370', deviceModel: 'Gamma', swarmColor: 'green', asicCount: 1 };
      const devPeer2: any = { address: 'bitaxe-102.local', connectionAddress: '192.168.1.102', ipv4: '192.168.1.102', ASICModel: 'BM1370', deviceModel: 'Gamma', swarmColor: 'green', asicCount: 1 };
      const devPeer3: any = { address: 'bitaxe-103.local', connectionAddress: '192.168.1.103', ipv4: '192.168.1.103', ASICModel: 'BM1370', deviceModel: 'Gamma', swarmColor: 'green', asicCount: 1 };

      component.currentDeviceIp = '192.168.1.101';
      component.swarm = [devLocal, devPeer2, devPeer3];
      component.openFleetOtaModal();

      expect(component.otaTargets.map(t => t.address)).toEqual(['192.168.1.102', '192.168.1.103', localHost]);
      expect(component.otaTargets[2].isLocal).toBeTrue();

      const callLog: string[] = [];
      const sysService = TestBed.inject(SystemApiService);
      spyOn(sysService, 'performWWWOTAUpdate').and.callFake((_file: any, uri?: string) => {
        callLog.push(`www:${uri || 'local'}`);
        if (uri === 'http://192.168.1.102') {
          return throwError(() => ({ status: 0, message: 'CORS blocked' }));
        }
        return of(new HttpResponse({ status: 200, body: 'OK' }));
      });
      spyOn(sysService, 'performOTAUpdate').and.callFake((_file: any, uri?: string) => {
        callLog.push(`fw:${uri || 'local'}`);
        return of(new HttpResponse({ status: 200, body: 'OK' }));
      });

      component.otaWwwFile = new File(['www'], 'www.bin');
      component.otaFirmwareFile = new File(['fw'], 'esp-miner.bin');

      await component.executeFleetOta();

      expect(callLog).toEqual([
        'www:http://192.168.1.102',
        'www:http://192.168.1.103',
        'fw:http://192.168.1.103',
        'www:local',
        'fw:local',
      ]);
      expect(component.otaTargets[0].status).toBe('error');
      expect(component.otaTargets[1].status).toBe('rebooting');
      expect(component.otaTargets[2].status).toBe('rebooting');
    });

    it('renders responsive swarm-table-wrapper with Version and action buttons', () => {
      component.swarm = [{
        address: 'bitaxe-102.local',
        connectionAddress: '192.168.1.102',
        ipv4: '192.168.1.102',
        ASICModel: 'BM1370',
        deviceModel: 'Gamma',
        swarmColor: 'green',
        asicCount: 1,
        hashRate: 1000,
        power: 16,
        bestDiff: 1000,
        sharesAccepted: 10,
        sharesRejected: 0,
        uptimeSeconds: 100,
        temp: 58,
        poolDifficulty: 1000,
        version: 'bd3c97e-dirty',
      }];
      component.gridView = false;
      component['calculateTotals']();
      fixture.detectChanges();

      const wrapper = fixture.nativeElement.querySelector('.swarm-table-wrapper');
      expect(wrapper).not.toBeNull();
      expect(wrapper.textContent).toContain('Version');
      expect(wrapper.textContent).toContain('bd3c97e-dirty');
      expect(wrapper.querySelectorAll('.swarm-actions-cell p-button').length).toBe(5);
    });
  });
});
