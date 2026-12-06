import { ComponentFixture, fakeAsync, flush, TestBed, tick } from '@angular/core/testing';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideHttpClient } from '@angular/common/http';
import { provideToastr } from 'ngx-toastr';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { MessageModule } from 'primeng/message';
import { TooltipModule } from 'primeng/tooltip';

import { EditComponent } from './edit.component';
import { PrimeNGModule } from 'src/app/prime-ng.module';
import { DateAgoPipe } from 'src/app/pipes/date-ago.pipe';
import { LiveDataService } from 'src/app/services/live-data.service';
import { SystemApiService } from 'src/app/services/system.service';

describe('EditComponent', () => {
  let component: EditComponent;
  let fixture: ComponentFixture<EditComponent>;
  let infoSubject: BehaviorSubject<any>;
  let systemApiSpy: jasmine.SpyObj<SystemApiService>;

  const baseInfo = {
    display: 'SSD1306 (128x32)',
    rotation: 0,
    invertscreen: 0,
    displayTimeout: -1,
    coreVoltage: 1165,
    targetVoltage: 1150,
    frequency: 475,
    targetFrequency: 550,
    dvfsProfile: 2,
    autofanspeed: 1,
    minFanSpeed: 25,
    manualFanSpeed: 70,
    temptarget: 60,
    overheat_mode: 0,
    statsFrequency: 30,
    statsLimit: 720,
    overclockEnabled: 0,
  };

  beforeEach(() => {
    infoSubject = new BehaviorSubject<any>(baseInfo);
    systemApiSpy = jasmine.createSpyObj('SystemApiService', ['getAsicSettings', 'updateSystem', 'getInfo', 'restart']);
    systemApiSpy.getAsicSettings.and.returnValue(of({
      ASICModel: 'BM1370' as any,
      deviceModel: 'Gamma',
      swarmColor: 'purple',
      asicCount: 1,
      defaultFrequency: 485,
      frequencyOptions: [400, 485, 550],
      defaultVoltage: 1200,
      voltageOptions: [1100, 1150, 1200],
    }));
    systemApiSpy.updateSystem.and.returnValue(of(undefined));

    TestBed.configureTestingModule({
      declarations: [EditComponent, DateAgoPipe],
      imports: [
        ReactiveFormsModule,
        FormsModule,
        NoopAnimationsModule,
        PrimeNGModule,
        MessageModule,
        TooltipModule,
      ],
      providers: [
        provideHttpClient(),
        provideToastr(),
        provideRouter([]),
        { provide: LiveDataService, useValue: { info$: infoSubject.asObservable() } },
        { provide: SystemApiService, useValue: systemApiSpy },
      ]
    });
    fixture = TestBed.createComponent(EditComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should initialize frequency and coreVoltage from targetFrequency and targetVoltage when present', () => {
    expect(component.form.get('frequency')?.value).toBe(550);
    expect(component.form.get('coreVoltage')?.value).toBe(1150);
    expect(component.form.get('dvfsProfile')?.value).toBe(2);
  });

  it('should fall back to frequency, coreVoltage, and Manual dvfsProfile when targets are undefined', () => {
    const fallbackFixture = TestBed.createComponent(EditComponent);
    const fallbackComponent = fallbackFixture.componentInstance;

    const { targetFrequency, targetVoltage, dvfsProfile, ...infoWithoutTargets } = baseInfo;
    infoSubject.next(infoWithoutTargets);
    fallbackFixture.detectChanges();

    expect(fallbackComponent.form.get('frequency')?.value).toBe(475);
    expect(fallbackComponent.form.get('coreVoltage')?.value).toBe(1165);
    expect(fallbackComponent.form.get('dvfsProfile')?.value).toBe(0);
  });

  it('should save dvfsProfile changes (0..4) via updateSystem without requiring restart and reject > 4', () => {
    const dvfsControl = component.form.get('dvfsProfile')!;

    for (const profile of [0, 1, 2, 3, 4]) {
      systemApiSpy.updateSystem.calls.reset();
      dvfsControl.setValue(profile);
      dvfsControl.markAsDirty();

      expect(dvfsControl.valid).toBeTrue();
      expect(component.isRestartRequired).toBeFalse();

      component.updateSystem();

      expect(systemApiSpy.updateSystem).toHaveBeenCalledWith(
        '',
        jasmine.objectContaining({
          frequency: 550,
          coreVoltage: 1150,
          dvfsProfile: profile,
        })
      );
    }

    dvfsControl.setValue(5);
    expect(dvfsControl.valid).toBeFalse();
  });

  it('should gate Enable Overclock Mode behind confirmation and update Adaptive label dynamically', fakeAsync(() => {
    const nativeEl: HTMLElement = fixture.nativeElement;
    const findButton = (text: string): HTMLButtonElement | undefined =>
      Array.from(nativeEl.querySelectorAll('button')).find(b => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

    expect(component.settingsUnlocked).toBeFalse();
    expect(component.dvfsProfileOptions.find(o => o.value === 4)?.name)
      .toBe('Adaptive (2D Bandit 500–675 MHz)');
    expect(findButton('Enable Overclock Mode')).toBeTruthy();
    expect(findButton('Disable Overclock Mode')).toBeUndefined();

    // Request enable opens confirmation dialog without saving yet
    findButton('Enable Overclock Mode')!.click();
    fixture.detectChanges();
    tick();

    expect(component.overclockConfirmVisible).toBeTrue();
    expect(systemApiSpy.updateSystem).not.toHaveBeenCalled();

    // Canceling closes confirmation without enabling
    component.cancelEnableOverclockMode();
    fixture.detectChanges();
    tick();
    expect(component.overclockConfirmVisible).toBeFalse();
    expect(component.settingsUnlocked).toBeFalse();
    expect(systemApiSpy.updateSystem).not.toHaveBeenCalled();

    // Confirming enables Overclock Mode, persists overclockEnabled=1, and updates Adaptive label
    component.requestEnableOverclockMode();
    fixture.detectChanges();
    tick();
    component.confirmEnableOverclockMode();
    fixture.detectChanges();
    tick();

    expect(component.overclockConfirmVisible).toBeFalse();
    expect(component.settingsUnlocked).toBeTrue();
    expect(systemApiSpy.updateSystem).toHaveBeenCalledWith('', { overclockEnabled: 1 });
    expect(component.dvfsProfileOptions.find(o => o.value === 4)?.name)
      .toBe('Adaptive (2D Bandit 500–775 MHz OC)');
    expect(findButton('Disable Overclock Mode')).toBeTruthy();
    expect(findButton('Enable Overclock Mode')).toBeUndefined();

    // Disabling returns to conservative label and persists overclockEnabled=0
    systemApiSpy.updateSystem.calls.reset();
    findButton('Disable Overclock Mode')!.click();
    fixture.detectChanges();
    tick();

    expect(component.settingsUnlocked).toBeFalse();
    expect(systemApiSpy.updateSystem).toHaveBeenCalledWith('', { overclockEnabled: 0 });
    expect(component.dvfsProfileOptions.find(o => o.value === 4)?.name)
      .toBe('Adaptive (2D Bandit 500–675 MHz)');
    flush();
  }));

  it('should initialize Adaptive OC label when overclockEnabled is 1 in NVS', () => {
    const ocFixture = TestBed.createComponent(EditComponent);
    const ocComponent = ocFixture.componentInstance;

    infoSubject.next({ ...baseInfo, overclockEnabled: 1 });
    ocFixture.detectChanges();

    expect(ocComponent.settingsUnlocked).toBeTrue();
    expect(ocComponent.dvfsProfileOptions.find(o => o.value === 4)?.name)
      .toBe('Adaptive (2D Bandit 500–775 MHz OC)');
  });
});
